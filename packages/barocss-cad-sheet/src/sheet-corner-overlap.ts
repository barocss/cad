import { faceGeometry } from '@barocss/cad/plugin';
import type { Brep, BrepFace } from '@barocss/cad/plugin';
import type { BrepAffine } from '@barocss/cad/plugin';
import { baseName } from '@barocss/cad/plugin';
import { add, cross, dot, len, scale, sub, unit } from '@barocss/cad/plugin';
import type { ProfileSegmentInput } from '@barocss/cad/plugin';
import type { Point } from '@barocss/cad/plugin';
import type { CornerOverlapMode, SheetBendReport, SheetReport } from './sheet-metal.js';

export interface CornerOverlapInput {
  readonly mode?: CornerOverlapMode;
  readonly cornerGap?: number;
  readonly overlapRatio?: number;
}

export interface CornerPrismSpec {
  readonly outer: readonly ProfileSegmentInput[];
  readonly from: number;
  readonly height: number;
  readonly tag: string;
  readonly matrix: BrepAffine['matrix'];
  readonly origin: Point;
  readonly names?: { readonly outer: readonly string[]; readonly bottom: string; readonly top: string };
  readonly clip?: CornerPrismSpec;
}

export interface PlannedCornerEnd {
  readonly end: 'lo' | 'hi';
  /** Adjusted bend-zone endpoint on the new flange along w2. */
  readonly zBendEnd: number;
  /** Straight-leg endpoint along w2 at s=0 and s=straight on the new flange. */
  readonly zLegEndAt0: number;
  readonly zLegEndAtStraight: number;
  /** True when the adjacent flange cut leaves a trim edge at zEnd; slight trim extension avoids coplanar sliver. */
  readonly trimExtend: number;
  /** Difference cutters to apply to the existing plate/adjacent flange before plateAdds and trimming. */
  readonly plateCuts: readonly CornerPrismSpec[];
  /** Additive leg extensions on the existing flange (for bend-outside / miter when leg extends past edge vertex). */
  readonly plateAdds: readonly CornerPrismSpec[];
  /** Difference cutters to apply to the existing plate/adjacent flange AFTER plateAdds (e.g. miter bevel slices). */
  readonly platePostCuts?: readonly CornerPrismSpec[];
  /** Additive leg extension on the new flange (before main union). */
  readonly pieceAdds: readonly CornerPrismSpec[];
  /** Subtractive miter cut on the new flange leg (when leg tilts inward so top tapers inside bend stop). */
  readonly pieceCuts: readonly CornerPrismSpec[];
}

export interface CornerOverlapPlan {
  readonly ends: readonly PlannedCornerEnd[];
  readonly z0Bend: number;
  readonly z1Bend: number;
  readonly z0Trim: number;
  readonly z1Trim: number;
  readonly effectiveMode?: CornerOverlapMode;
  readonly effectiveGap?: number;
  readonly effectiveRatio?: number;
}

interface AdjacentFlangeInfo {
  readonly kind: 'same-base' | 'coplanar-return';
  readonly bend: SheetBendReport;
  readonly lInFace: BrepFace;
  readonly lOutFace: BrepFace;
  readonly baseNormal1: Point;
  readonly pWall1Out: Point;
  readonly m1: Point;
  readonly axis1: Point;
  readonly dirOut1: Point;
  readonly th1: number;
  readonly sin1: number;
  readonly cos1: number;
  readonly d1: Point;
  readonly k1Out: Point;
  readonly pIn1: Point;
  readonly pOut1: Point;
  readonly pTanBase1: Point;
  readonly c1Cyl: Point;
  readonly r1: number;
  readonly straight1: number;
  readonly curBendMaxU1: number;
  readonly curLegMaxU1: number;
  readonly curMinU1: number;
  readonly innerFaces: readonly BrepFace[];
  readonly outerFaces: readonly BrepFace[];
}

function collectFaceVertices(brep: Brep, faceIds: ReadonlySet<string>): Point[] {
  const loopFace = new Map(brep.loops.map(l => [l.id, l.face]));
  const edges = new Map(brep.edges.map(e => [e.id, e]));
  const pts: Point[] = [];
  for (const ce of brep.coedges) {
    if (!faceIds.has(loopFace.get(ce.loop)!)) continue;
    const cps = edges.get(ce.edge)!.curve.controlPoints;
    for (const p of cps) pts.push(p);
  }
  return pts;
}

function minDistToFaceEdges(brep: Brep, faces: readonly BrepFace[], target: Point): number {
  const fset = new Set(faces.map(f => f.id));
  const loopFace = new Map(brep.loops.map(l => [l.id, l.face]));
  const edges = new Map(brep.edges.map(e => [e.id, e]));
  let best = Infinity;
  for (const ce of brep.coedges) {
    if (!fset.has(loopFace.get(ce.loop)!)) continue;
    const cps = edges.get(ce.edge)!.curve.controlPoints;
    for (let i = 0; i < cps.length; i++) {
      const d = len(sub(cps[i], target));
      if (d < best) best = d;
      if (i + 1 < cps.length) {
        const a = cps[i], b = cps[i + 1], ab = sub(b, a), ab2 = dot(ab, ab);
        if (ab2 > 1e-18) {
          const t = Math.max(0, Math.min(1, dot(sub(target, a), ab) / ab2));
          const proj = add(a, scale(ab, t));
          const dp = len(sub(proj, target));
          if (dp < best) best = dp;
        }
      }
    }
  }
  return best;
}

function findAdjacentFlangeAtEnd(params: {
  readonly brep: Brep;
  readonly sheet: SheetReport;
  readonly baseNormal: Point;
  readonly edgeA: Point;
  readonly pEnd: Point;
  readonly m2: Point;
  readonly dirOut2: Point;
  readonly trim2: number;
  readonly th2: number;
  readonly R2: number;
  readonly gap: number;
}): AdjacentFlangeInfo | null {
  const { brep, sheet, baseNormal: n, edgeA, pEnd, m2, dirOut2, trim2, th2, R2, gap } = params;
  const T = sheet.thickness;
  const k2OutRef = sub(scale(m2, Math.sin(th2)), scale(n, Math.cos(th2)));
  const pi2RefOut = add(edgeA, add(scale(m2, -trim2 + (R2 + T) * Math.sin(th2)), scale(n, R2 - (R2 + T) * Math.cos(th2))));
  const edgeToFaces = new Map<string, BrepFace[]>();
  const loopFace = new Map(brep.loops.map(l => [l.id, brep.faces.find(f => f.id === l.face)!]));
  for (const ce of brep.coedges) {
    const face = loopFace.get(ce.loop);
    if (!face) continue;
    const arr = edgeToFaces.get(ce.edge) ?? [];
    if (!arr.some(f => f.id === face.id)) arr.push(face);
    edgeToFaces.set(ce.edge, arr);
  }
  const edgeMap = new Map(brep.edges.map(e => [e.id, e]));

  let best: AdjacentFlangeInfo | null = null;
  let bestDist = Infinity;

  for (const b1 of sheet.bends) {
    const inTarget = baseName(b1.inner);
    const outTarget = baseName(b1.outer);
    const innerFaces = brep.faces.filter(f => baseName(f.name ?? f.id) === inTarget);
    const outerFaces = brep.faces.filter(f => baseName(f.name ?? f.id) === outTarget);
    if (!innerFaces.length || !outerFaces.length) continue;

    const gCyl = faceGeometry(innerFaces[0]);
    if (gCyl.kind !== 'cylinder') continue;
    const axis1 = unit(b1.axis.direction);
    // Corner flange cannot be parallel to our edge's direction.
    if (Math.abs(dot(axis1, dirOut2)) > 1 - 1e-4) continue;

    // Resolve tangent planar leg faces & base skin side across straight edges of innerFaces & outerFaces.
    const findTangentPlanes = (cylFaces: readonly BrepFace[]): { readonly face: BrepFace; readonly normal: Point; readonly origin: Point }[] => {
      const found: { readonly face: BrepFace; readonly normal: Point; readonly origin: Point }[] = [];
      const seenFaces = new Set<string>();
      const seenEdges = new Set<string>();
      for (const cf of cylFaces) {
        for (const l of brep.loops) {
          if (l.face !== cf.id) continue;
          for (const cid of l.coedges) {
            const ce = brep.coedges.find(c => c.id === cid);
            if (!ce || seenEdges.has(ce.edge)) continue;
            seenEdges.add(ce.edge);
            const e = edgeMap.get(ce.edge)!;
            const cps = e.curve.controlPoints;
            if (e.curve.degree !== 1 || cps.length !== 2) continue;
            const ed = sub(cps[1], cps[0]);
            const el = len(ed);
            if (!(el > 1e-8) || Math.abs(dot(ed, axis1)) / el < 1 - 1e-4) continue;
            for (const adj of edgeToFaces.get(e.id) ?? []) {
              if (adj.id === cf.id || seenFaces.has(adj.id)) continue;
              const ga = faceGeometry(adj);
              if (ga.kind !== 'plane') continue;
              if (Math.abs(dot(ga.n, axis1)) > 1e-4) continue; // cap face, not tangent face
              seenFaces.add(adj.id);
              found.push({ face: adj, normal: unit(ga.n), origin: ga.o });
            }
          }
        }
      }
      return found;
    };

    const inPlanes = findTangentPlanes(innerFaces);
    const outPlanes = findTangentPlanes(outerFaces);
    if (!inPlanes.length || !outPlanes.length) continue;

    // Classify either a same-base-plane corner (both bends off base plate `n`) or a coplanar inward
    // return-flange corner (bends off perpendicular walls whose legs lie in the same roof plane `k2OutRef`).
    let cornerKind: 'same-base' | 'coplanar-return' | null = null;
    let baseNormal1: Point = n;
    let pBase1In: Point = edgeA;
    let inLegFace: BrepFace | null = null;
    let outLegFace: BrepFace | null = null;

    const sameBaseIn = inPlanes.find(p => dot(p.normal, n) > 1 - 1e-4 && Math.abs(dot(sub(p.origin, edgeA), n)) <= 1e-3);
    const sameBaseOut = outPlanes.find(p => dot(p.normal, n) > 1 - 1e-4 && Math.abs(dot(sub(p.origin, edgeA), n) + T) <= 1e-3);
    if (sameBaseIn || sameBaseOut) {
      inLegFace = inPlanes.find(p => Math.abs(Math.abs(dot(p.normal, n)) - 1) > 1e-5)?.face ?? null;
      outLegFace = outPlanes.find(p => Math.abs(Math.abs(dot(p.normal, n)) - 1) > 1e-5)?.face ?? null;
      if (inLegFace && outLegFace) {
        cornerKind = 'same-base';
        baseNormal1 = n;
        pBase1In = edgeA;
      }
    }

    if (!cornerKind) {
      // Check coplanar return-flange: outer leg plane matches our bent leg's outer plane `k2OutRef` at `pi2RefOut`.
      const coplanarOutLeg = outPlanes.find(p =>
        dot(p.normal, k2OutRef) > 1 - 1e-4 && Math.abs(dot(sub(p.origin, pi2RefOut), k2OutRef)) <= 1e-2,
      );
      const coplanarInLeg = inPlanes.find(p =>
        dot(p.normal, k2OutRef) < -1 + 1e-4 && Math.abs(dot(sub(p.origin, pi2RefOut), k2OutRef) + T) <= 1e-2,
      );
      if (coplanarOutLeg && coplanarInLeg) {
        const wallIn = inPlanes.find(p => p.face.id !== coplanarInLeg.face.id);
        const wallOut = outPlanes.find(p => p.face.id !== coplanarOutLeg.face.id);
        if (wallIn || wallOut) {
          // Wall inner skin normal points into the sheet interior (`wallIn.normal` or `-wallOut.normal`).
          baseNormal1 = wallIn ? wallIn.normal : scale(wallOut!.normal, -1);
          // Walls must meet at an angle (not coplanar), and `dirOut2` must point toward wall1.
          if (Math.abs(dot(baseNormal1, n)) < 1 - 1e-4 && dot(dirOut2, baseNormal1) < -1e-4) {
            pBase1In = wallIn ? wallIn.origin : add(wallOut!.origin, scale(baseNormal1, T));
            inLegFace = coplanarInLeg.face;
            outLegFace = coplanarOutLeg.face;
            cornerKind = 'coplanar-return';
          }
        }
      }
    }

    if (!cornerKind || !inLegFace || !outLegFace) continue;

    const gIn = faceGeometry(inLegFace);
    const gOut = faceGeometry(outLegFace);
    if (gIn.kind !== 'plane' || gOut.kind !== 'plane') continue;
    const k1Out = unit(gOut.n);
    const m1Raw = sub(k1Out, scale(baseNormal1, dot(k1Out, baseNormal1)));
    const sin1 = len(m1Raw);
    if (!(sin1 > 1e-6)) continue;
    const m1 = scale(m1Raw, 1 / sin1);
    const cos1 = -dot(k1Out, baseNormal1);
    const th1 = Math.atan2(sin1, cos1);
    const d1 = add(scale(m1, cos1), scale(baseNormal1, sin1));

    if (cornerKind === 'same-base') {
      // Must meet along our edge's outward end direction dirOut2.
      if (dot(dirOut2, m1) <= 1e-4) continue;
    } else {
      // Coplanar return flanges share the same rim direction m1 ≈ m2 and bend inward toward each other.
      if (dot(m1, m2) < 1 - 1e-4) continue;
    }

    // Must be physically adjacent to pEnd.
    const dist = Math.min(
      minDistToFaceEdges(brep, innerFaces, pEnd),
      minDistToFaceEdges(brep, outerFaces, pEnd),
    );
    const reachLimit = Math.max(0.5, b1.setback + trim2 + T + gap * 2 + 1.5);
    if (dist > reachLimit) continue;

    const dirOut1 = cornerKind === 'same-base'
      ? (dot(axis1, m2) >= 0 ? axis1 : scale(axis1, -1))
      : (dot(axis1, n) <= 0 ? axis1 : scale(axis1, -1));
    const r1 = gCyl.r;
    const c1Cyl = gCyl.c;
    // Project c1Cyl onto wall1's inner base skin plane (distance r1 along -baseNormal1 from bend center).
    const baseHeight1 = dot(pBase1In, baseNormal1);
    const pTanBase1: Point = add(c1Cyl, scale(baseNormal1, baseHeight1 - dot(c1Cyl, baseNormal1)));
    const pWall1Out: Point = add(pBase1In, scale(baseNormal1, -T));

    const legOutIds = new Set(brep.faces.filter(f => baseName(f.name ?? f.id) === baseName(outLegFace.name ?? outLegFace.id)).map(f => f.id));
    const bendIds = new Set([...innerFaces.map(f => f.id), ...outerFaces.map(f => f.id)]);
    const legVerts = collectFaceVertices(brep, legOutIds);
    const bendVerts = collectFaceVertices(brep, bendIds);

    let straight1 = 0;
    const pi1Ref = add(pTanBase1, add(scale(m1, r1 * sin1), scale(baseNormal1, r1 * (1 - cos1))));
    let curLegMaxU1 = -Infinity;
    let curMinU1 = Infinity;
    for (const v of legVerts) {
      const s = dot(sub(v, pi1Ref), d1);
      if (s > straight1) straight1 = s;
      const u1 = dot(v, dirOut1);
      if (u1 > curLegMaxU1) curLegMaxU1 = u1;
      if (u1 < curMinU1) curMinU1 = u1;
    }
    let curBendMaxU1 = -Infinity;
    for (const v of bendVerts) {
      const u1 = dot(v, dirOut1);
      if (u1 > curBendMaxU1) curBendMaxU1 = u1;
      if (u1 < curMinU1) curMinU1 = u1;
    }

    if (dist < bestDist) {
      bestDist = dist;
      best = {
        kind: cornerKind,
        bend: b1,
        lInFace: inLegFace,
        lOutFace: outLegFace,
        baseNormal1,
        pWall1Out,
        m1,
        axis1,
        dirOut1,
        th1,
        sin1,
        cos1,
        d1,
        k1Out,
        pIn1: gIn.o,
        pOut1: gOut.o,
        pTanBase1,
        c1Cyl,
        r1,
        straight1,
        curBendMaxU1,
        curLegMaxU1,
        curMinU1,
        innerFaces,
        outerFaces,
      };
    }
  }

  return best;
}

/** Build an affine prism spec from 3 orthogonal basis axes (X, Y, Z) with origin O. */
function makePrismSpec(params: {
  readonly outer: readonly ProfileSegmentInput[];
  readonly from: number;
  readonly height: number;
  readonly tag: string;
  readonly xAxis: Point;
  readonly yAxis: Point;
  readonly zAxis: Point;
  readonly origin: Point;
  readonly names?: { readonly outer: readonly string[]; readonly bottom: string; readonly top: string };
  readonly clip?: CornerPrismSpec;
}): CornerPrismSpec {
  const { xAxis: X, yAxis: Y, zAxis: Z, origin, ...rest } = params;
  return {
    ...rest,
    origin,
    matrix: [X[0], Y[0], Z[0], X[1], Y[1], Z[1], X[2], Y[2], Z[2]],
  };
}

function reverseLoopNames(outer: readonly string[]): string[] {
  const n = outer.length;
  return outer.map((_, i) => outer[(n - 2 - i + n) % n]);
}

function makeRightHandedPrism(params: {
  readonly uVec: Point;
  readonly vVec: Point;
  readonly zVec: Point;
  readonly origin: Point;
  readonly uvPts: readonly [number, number][];
  readonly from: number;
  readonly height: number;
  readonly tag: string;
  readonly names?: { readonly outer: readonly string[]; readonly bottom: string; readonly top: string };
}): CornerPrismSpec {
  const { uVec, vVec, zVec, origin, uvPts, from, height, tag, names } = params;
  // Ensure CCW orientation in (uVec, vVec) projected onto +zVec, with det = +1,
  // permuting `names.outer` in lockstep whenever the polygon loop is reversed (#30546).
  const det = dot(cross(uVec, vVec), zVec);
  let area = 0;
  for (let i = 0; i < uvPts.length; i++) {
    const a = uvPts[i], b = uvPts[(i + 1) % uvPts.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  const reversedForArea = area < 0;
  const ordered = reversedForArea ? [...uvPts].reverse() : uvPts;
  let outerNames = names ? (reversedForArea ? reverseLoopNames(names.outer) : [...names.outer]) : undefined;
  if (det >= 0) {
    return makePrismSpec({
      outer: ordered.map(p => ({ kind: 'line' as const, start: p })),
      from,
      height,
      tag,
      xAxis: uVec,
      yAxis: vVec,
      zAxis: zVec,
      origin,
      ...(names && outerNames ? { names: { outer: outerNames, bottom: names.bottom, top: names.top } } : {}),
    });
  }
  const swapped = ordered.map(([u, v]): [number, number] => [v, u]).reverse();
  if (outerNames) outerNames = reverseLoopNames(outerNames);
  return makePrismSpec({
    outer: swapped.map(p => ({ kind: 'line' as const, start: p })),
    from,
    height,
    tag,
    xAxis: vVec,
    yAxis: uVec,
    zAxis: zVec,
    origin,
    ...(names && outerNames ? { names: { outer: outerNames, bottom: names.bottom, top: names.top } } : {}),
  });
}

/**
 * Plan closed-corner cuts & leg extensions for `sheetFlange` across `butt`, `partial`, and `full` overlap modes.
 * Zero changes occur when neither the flange nor adjacent corner bends specify cornerOverlap.
 */
export function planCornerOverlap(params: {
  readonly brep: Brep;
  readonly sheet: SheetReport;
  readonly at: string;
  readonly edgeA: Point;
  readonly edgeB: Point;
  readonly m2: Point;
  readonly n: Point;
  readonly w2: Point;
  readonly z0: number;
  readonly z1: number;
  readonly zlo: number;
  readonly zhi: number;
  readonly T: number;
  readonly R2: number;
  readonly th2: number;
  readonly trim2: number;
  readonly straight2: number;
  readonly overlap: CornerOverlapInput;
  readonly fail: (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY', msg: string) => never;
}): CornerOverlapPlan {
  const { brep, sheet, at, edgeA, m2, n, w2, z0, z1, zlo, zhi, T, R2, th2, trim2, straight2, overlap, fail } = params;
  const tol = 1e-4;
  const endsSpec: { end: 'lo' | 'hi'; zEnd: number; dirSign: 1 | -1; dirOut2: Point; endOff: number }[] = [
    { end: 'lo', zEnd: z0, dirSign: -1, dirOut2: scale(w2, -1), endOff: z0 - zlo },
    { end: 'hi', zEnd: z1, dirSign: 1, dirOut2: w2, endOff: zhi - z1 },
  ];

  // Probe both ends against existing sheet.bends first so an inherited cornerOverlap from F1 still triggers cleanly.
  const preliminaryMatches = endsSpec.map(eSpec => {
    if (eSpec.endOff > tol) return null;
    const pEnd = add(edgeA, scale(w2, eSpec.zEnd));
    return {
      ...eSpec,
      pEnd,
      adj: findAdjacentFlangeAtEnd({
        brep,
        sheet,
        baseNormal: n,
        edgeA,
        pEnd,
        m2,
        dirOut2: eSpec.dirOut2,
        trim2,
        th2,
        R2,
        gap: overlap.cornerGap ?? 0.2,
      }),
    };
  });

  const inheritedMode = preliminaryMatches.find(m => m?.adj?.bend.cornerOverlap)?.adj?.bend.cornerOverlap;
  const effectiveMode = overlap.mode ?? inheritedMode;
  if (!effectiveMode) {
    return { ends: [], z0Bend: z0, z1Bend: z1, z0Trim: z0, z1Trim: z1 };
  }

  const gapDefault = overlap.cornerGap ?? preliminaryMatches.find(m => m?.adj?.bend.cornerGap !== undefined)?.adj?.bend.cornerGap ?? 0.2;
  const ratioDefault = overlap.overlapRatio ?? preliminaryMatches.find(m => m?.adj?.bend.overlapRatio !== undefined)?.adj?.bend.overlapRatio ?? 0.5;
  const gap = gapDefault;
  const ratio = ratioDefault;

  if (!(gap > 0) || !Number.isFinite(gap)) {
    fail('PARAMETER', `[GAP_SIZE] cornerGap must be a finite number above 0 mm (got ${gap})`);
  }
  if (effectiveMode === 'partial' && !(ratio > 0 && ratio < 1 && Number.isFinite(ratio))) {
    fail('PARAMETER', `overlapRatio for partial cornerOverlap must lie strictly between 0 and 1 (got ${ratio})`);
  }

  const sin2 = Math.sin(th2), cos2 = Math.cos(th2);
  const d2 = add(scale(m2, cos2), scale(n, sin2));
  const k2Out = sub(scale(m2, sin2), scale(n, cos2));
  const pi2Base = add(edgeA, add(scale(m2, -trim2 + R2 * sin2), scale(n, R2 * (1 - cos2))));
  const pTan2Base = add(edgeA, scale(m2, -trim2));

  const ends: PlannedCornerEnd[] = [];
  let z0Bend = z0, z1Bend = z1;
  let z0Trim = z0, z1Trim = z1;

  for (const match of preliminaryMatches) {
    if (!match || !match.adj) continue;
    const { end, dirSign, dirOut2, adj } = match;

    if (adj.kind === 'coplanar-return') {
      // Coplanar inward return flanges on perpendicular walls meet in the same roof plane (`k1Out ≈ k2Out`):
      // close the corner with a symmetric 45° miter (exact perpendicular gap `gap`) and flush base cuts (#30546).
      const plateCuts: CornerPrismSpec[] = [];
      const plateAdds: CornerPrismSpec[] = [];
      const pieceAdds: CornerPrismSpec[] = [];
      const pieceCuts: CornerPrismSpec[] = [];

      const pWall2Out = add(edgeA, scale(n, -T));
      const dMiter = gap / Math.SQRT2;
      const denom2 = dot(dirOut2, adj.baseNormal1); // < 0 (points toward wall1 outer face)
      const denom1 = dot(adj.dirOut1, n);           // < 0 (points toward wall2 outer face)
      if (Math.abs(denom2) < 1e-4 || Math.abs(denom1) < 1e-4) continue;

      const x2InAt = (s2: number): number => dot(sub(add(pi2Base, scale(d2, s2)), pWall2Out), n);
      const legStopSOut2 = (s2: number): number =>
        (x2InAt(s2) + dMiter - dot(sub(pi2Base, adj.pWall1Out), adj.baseNormal1)) / denom2;

      const pi1Anchored = sub(
        add(adj.pTanBase1, add(scale(adj.m1, adj.r1 * adj.sin1), scale(adj.baseNormal1, adj.r1 * (1 - adj.cos1)))),
        scale(adj.dirOut1, dot(adj.pTanBase1, adj.dirOut1)),
      );
      const y1InAt = (s1: number): number => dot(sub(add(pi1Anchored, scale(adj.d1, s1)), adj.pWall1Out), adj.baseNormal1);
      const legStopU1 = (s1: number): number =>
        (y1InAt(s1) + dMiter - dot(sub(pi1Anchored, pWall2Out), n)) / denom1;

      const sOut2Leg0 = legStopSOut2(0);
      const sOut2LegS = legStopSOut2(straight2);
      const u1Leg0 = legStopU1(0);
      const u1LegS = legStopU1(adj.straight1);

      // Stop both bends flush at the miter start so bend zones and walls never collide.
      const maxSOut2Bend = sOut2Leg0;
      const zBendAtEnd = Math.min(dirSign * match.zEnd, maxSOut2Bend) * dirSign;
      const maxU1Bend = u1Leg0;
      const zLegEndAt0 = dirSign * sOut2Leg0;
      const zLegEndAtStraight = dirSign * sOut2LegS;

      if (end === 'lo') z0Bend = zBendAtEnd;
      else z1Bend = zBendAtEnd;

      const trimExtend = trim2 > 0 ? Math.min(0.25, 0.5 * gap) : 0;
      if (end === 'lo') z0Trim = z0 - trimExtend;
      else z1Trim = z1 + trimExtend;

      // 1. Cut F1 bend back to `maxU1Bend` cleanly flush with wall1 trim plane (`m1 = 0`, no step into wall1).
      if (maxU1Bend < adj.curBendMaxU1 - 1e-5) {
        const xMax1 = adj.r1 + T + 2;
        const bendPoly: [number, number][] = [
          [0, -T - 1],
          [xMax1, -T - 1],
          [xMax1, adj.r1 + T + 1],
          [0, adj.r1 + T + 1],
        ];
        const u1To = Math.max(adj.curBendMaxU1, u1Leg0, u1LegS) + 2;
        plateCuts.push(makeRightHandedPrism({
          uVec: adj.m1,
          vVec: adj.baseNormal1,
          zVec: adj.dirOut1,
          origin: adj.pTanBase1,
          uvPts: bendPoly,
          from: maxU1Bend - dot(adj.pTanBase1, adj.dirOut1),
          height: u1To - maxU1Bend,
          tag: `${at}.${end}.f1bcut`,
        }));
      }

      // 2. Miter-cut F1 straight leg along exact 45° symmetric line.
      if (Math.min(u1Leg0, u1LegS) < adj.curLegMaxU1 - 1e-5) {
        const sTop1 = adj.straight1 + 2;
        const u1LegAtTop = legStopU1(sTop1);
        const u1CutMax = Math.max(adj.curLegMaxU1, u1Leg0, u1LegS, u1LegAtTop) + 2;
        plateCuts.push(makeRightHandedPrism({
          uVec: adj.d1,
          vVec: adj.dirOut1,
          zVec: adj.k1Out,
          origin: sub(pi1Anchored, scale(adj.k1Out, dot(pi1Anchored, adj.k1Out) - dot(adj.pIn1, adj.k1Out))),
          uvPts: [
            [-1, legStopU1(-1)],
            [-1, u1CutMax],
            [sTop1, u1CutMax],
            [sTop1, u1LegAtTop],
          ],
          from: -1,
          height: T + 2,
          tag: `${at}.${end}.f1lcut`,
        }));
      }

      // 3. Miter-cut new return flange F2 straight leg cleanly inside `zBendAtEnd`.
      const sOut2Bend = dirSign * zBendAtEnd;
      if (Math.min(sOut2Leg0, sOut2LegS) < sOut2Bend - 1e-5) {
        const sTop2 = straight2 + 2;
        const sOut2LegAtTop = legStopSOut2(sTop2);
        const sOut2CutMax = Math.max(sOut2Bend, sOut2Leg0, sOut2LegS, sOut2LegAtTop) + 2;
        pieceCuts.push(makeRightHandedPrism({
          uVec: d2,
          vVec: dirOut2,
          zVec: k2Out,
          origin: pi2Base,
          uvPts: [
            [0, sOut2Leg0],
            [0, sOut2CutMax],
            [sTop2, sOut2CutMax],
            [sTop2, sOut2LegAtTop],
          ],
          from: -1,
          height: T + 2,
          tag: `${at}.${end}.f2mcut`,
        }));
      }

      ends.push({
        end,
        zBendEnd: zBendAtEnd,
        zLegEndAt0,
        zLegEndAtStraight,
        trimExtend,
        plateCuts,
        plateAdds,
        pieceAdds,
        pieceCuts,
      });
      continue;
    }

    // Same-side check for leg overlap; if bent opposite ways, legs don't cross.
    const sameBendSide = dot(adj.d1, n) > 0;
    const sepVecLen = Math.max(0.5, len(sub(unit(adj.dirOut1), unit(dirOut2))));
    const dButt = Math.max(0.5 * gap, gap / sepVecLen);

    // 1. Safe bend zone endpoints (normal to each bend axis, keeping minimum clearance >= gap).
    // F2 bend cross section occupies x_m2 ∈ [-trim2, max(0, (R2+T)*sin2 - trim2)].
    const x2BendLo = -trim2;
    const x2BendHi = Math.max(0, (R2 + T) * sin2 - trim2);
    const worstX2DotM1 = Math.max(x2BendLo * dot(m2, adj.m1), x2BendHi * dot(m2, adj.m1));
    const maxSOut2Bend = (dot(sub(adj.pTanBase1, edgeA), adj.m1) - gap - worstX2DotM1) / dot(dirOut2, adj.m1);
    const zBendAtEnd = Math.min(dirSign * match.zEnd, maxSOut2Bend) * dirSign;

    // F1 bend stop along dirOut1 (world scalar u1 = dot(p, dirOut1)):
    const x1BendLo = 0;
    const x1BendHi = Math.max(0, adj.r1 + T);
    const worstX1DotM2 = Math.max(x1BendLo * dot(adj.m1, m2), x1BendHi * dot(adj.m1, m2));
    const dotEdgeOriginM1 = dot(sub(adj.pTanBase1, pTan2Base), m2);
    const maxU1Bend = dot(adj.pTanBase1, adj.dirOut1) + (-dotEdgeOriginM1 - gap - worstX1DotM2) / dot(adj.dirOut1, m2);

    // 2. Straight-leg overlap endpoints!
    const denom2 = dot(dirOut2, adj.k1Out);
    const goal2 = effectiveMode === 'full' ? T : effectiveMode === 'partial' ? ratio * T : -dButt;
    const legStopSOut2 = (s2: number) => {
      if (!sameBendSide) return dirSign * zBendAtEnd;
      const num = goal2 - dot(sub(pi2Base, adj.pIn1), adj.k1Out) - Math.max(0, T * dot(k2Out, adj.k1Out)) - s2 * dot(d2, adj.k1Out);
      return num / denom2;
    };
    const sOut2Leg0 = legStopSOut2(0);
    const sOut2LegS = legStopSOut2(straight2);
    const zLegEndAt0 = dirSign * sOut2Leg0;
    const zLegEndAtStraight = dirSign * sOut2LegS;

    // Symmetrically, F1 straight leg endpoint along dirOut1:
    const denom1 = dot(adj.dirOut1, k2Out);
    const goal1 = effectiveMode === 'butt' ? -dButt : -gap;
    const pi1Anchored = sub(
      add(adj.pTanBase1, add(scale(adj.m1, adj.r1 * adj.sin1), scale(n, adj.r1 * (1 - adj.cos1)))),
      scale(adj.dirOut1, dot(adj.pTanBase1, adj.dirOut1)),
    );
    const legStopU1 = (s1: number) => {
      if (!sameBendSide) return maxU1Bend;
      const num = goal1 - dot(sub(pi1Anchored, pi2Base), k2Out) - Math.max(0, T * dot(adj.k1Out, k2Out)) - s1 * dot(adj.d1, k2Out);
      return num / denom1;
    };
    const u1Leg0 = legStopU1(0);
    const u1LegS = legStopU1(adj.straight1);

    if (end === 'lo') z0Bend = zBendAtEnd;
    else z1Bend = zBendAtEnd;

    // Slight trim overshoot along e2 at corners where trim2 > 0 avoids coplanar end-face slivers while staying clear of F1 leg/bend.
    const trimExtend = trim2 > 0 ? Math.min(0.25, 0.5 * gap) : 0;
    if (end === 'lo') z0Trim = z0 - trimExtend;
    else z1Trim = z1 + trimExtend;

    const plateCuts: CornerPrismSpec[] = [];
    const plateAdds: CornerPrismSpec[] = [];
    const platePostCuts: CornerPrismSpec[] = [];
    const pieceAdds: CornerPrismSpec[] = [];
    const pieceCuts: CornerPrismSpec[] = [];

    // ---- Symmetric 3D thickness-bevel miter mode (#5620) ----
    if (effectiveMode === 'miter' && sameBendSide) {
      const diffK = sub(adj.k1Out, k2Out);
      const diffLen = len(diffK);
      if (diffLen > 1e-4) {
        const nCut2 = scale(diffK, 1 / diffLen); // outward from F2 toward F1 across bisecting outer-face miter plane
        const nCut1 = scale(nCut2, -1);          // outward from F1 toward F2
        const denomM2 = dot(dirOut2, nCut2);
        const denomM1 = dot(adj.dirOut1, nCut1);
        if (Math.abs(denomM2) > 1e-4 && Math.abs(denomM1) > 1e-4) {
          // Any point satisfying dot(p - pIn1, k1Out) === dot(p - pi2Base, k2Out) lies on the exact bisecting miter plane.
          const pMiter = scale(nCut2, (dot(adj.pIn1, adj.k1Out) - dot(pi2Base, k2Out)) / diffLen);
          const halfGap = 0.5 * gap;
          const makeMiterHalfSpace = (nCut: Point, refCorners: readonly Point[], tag: string, miterName: string, clip: CornerPrismSpec): CornerPrismSpec => {
            const seed: Point = Math.abs(nCut[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
            const xAxis = unit(sub(seed, scale(nCut, dot(seed, nCut))));
            const yAxis = cross(nCut, xAxis);
            let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity, zMax = -Infinity;
            for (const c of refCorners) {
              const rel = sub(c, pMiter);
              const px = dot(rel, xAxis), py = dot(rel, yAxis), pz = dot(rel, nCut);
              if (px < xMin) xMin = px;
              if (px > xMax) xMax = px;
              if (py < yMin) yMin = py;
              if (py > yMax) yMax = py;
              if (pz > zMax) zMax = pz;
            }
            const pad = Math.max(4, T * 2);
            const zFrom = -halfGap;
            const zTo = Math.max(zMax + pad, zFrom + 2);
            return makePrismSpec({
              outer: [
                { kind: 'line', start: [xMin - pad, yMin - pad] },
                { kind: 'line', start: [xMax + pad, yMin - pad] },
                { kind: 'line', start: [xMax + pad, yMax + pad] },
                { kind: 'line', start: [xMin - pad, yMax + pad] },
              ],
              from: zFrom,
              height: zTo - zFrom,
              tag,
              xAxis,
              yAxis,
              zAxis: nCut,
              origin: pMiter,
              names: {
                outer: [`${tag}.s0`, `${tag}.s1`, `${tag}.s2`, `${tag}.s3`],
                bottom: miterName,
                top: `${tag}.cap`,
              },
              clip,
            });
          };

          const legStopM2 = (s2: number, t2: number) =>
            (-halfGap - dot(sub(pi2Base, pMiter), nCut2) - s2 * dot(d2, nCut2) - t2 * dot(k2Out, nCut2)) / denomM2;
          const legStopM1 = (s1: number, t1: number) =>
            (-halfGap - dot(sub(pi1Anchored, pMiter), nCut1) - s1 * dot(adj.d1, nCut1) - t1 * dot(adj.k1Out, nCut1)) / denomM1;

          const sOut2Stops = [legStopM2(0, 0), legStopM2(0, T), legStopM2(straight2, 0), legStopM2(straight2, T)];
          const u1Stops = [legStopM1(0, 0), legStopM1(0, T), legStopM1(adj.straight1, 0), legStopM1(adj.straight1, T)];
          const sOut2MinM = Math.min(...sOut2Stops), sOut2MaxM = Math.max(...sOut2Stops);
          const u1MinM = Math.min(...u1Stops), u1MaxM = Math.max(...u1Stops);

          // 1. Cut F1 bend back cleanly to maxU1Bend.
          const cornerEndU1M = dot(match.pEnd, adj.dirOut1);
          if (maxU1Bend < Math.max(adj.curBendMaxU1, cornerEndU1M) - 1e-5) {
            const yBot1 = -T - 1;
            const xMax1 = adj.r1 + T + 2;
            const yTopAtXMax = adj.r1 - (xMax1 * adj.cos1) / adj.sin1;
            const bendPoly: [number, number][] = adj.cos1 > 1e-9 && yTopAtXMax <= yBot1 + 1e-6
              ? [[0, yBot1], [(adj.r1 - yBot1) * (adj.sin1 / adj.cos1), yBot1], [0, adj.r1]]
              : [[0, yBot1], [xMax1, yBot1], [xMax1, yTopAtXMax], [0, adj.r1]];
            const u1To = Math.max(adj.curBendMaxU1, u1MaxM, cornerEndU1M) + 2;
            plateCuts.push(makeRightHandedPrism({
              uVec: adj.m1,
              vVec: n,
              zVec: adj.dirOut1,
              origin: adj.pTanBase1,
              uvPts: bendPoly,
              from: maxU1Bend - dot(adj.pTanBase1, adj.dirOut1),
              height: u1To - maxU1Bend,
              tag: `${at}.${end}.f1bcut`,
            }));
          }

          // 2. Extend F1 straight leg past the miter plane if needed, then slice strictly inside s1 >= 0.
          const f1Origin = sub(pi1Anchored, scale(adj.k1Out, dot(pi1Anchored, adj.k1Out) - dot(adj.pIn1, adj.k1Out)));
          const u1StartInside = Math.max(adj.curMinU1 + 0.1, Math.min(adj.curLegMaxU1, maxU1Bend) - Math.min(1.5, Math.max(0.2, 0.25 * T)));
          const f1ExtEnd = u1MaxM + 1;
          if (f1ExtEnd > adj.curLegMaxU1 + 1e-5 && adj.straight1 > 1e-6 && f1ExtEnd > u1StartInside + 1e-5) {
            const inName = adj.lInFace.name ?? `${at}.${end}.in`;
            const outName = adj.lOutFace.name ?? `${at}.${end}.out`;
            plateAdds.push(makeRightHandedPrism({
              uVec: adj.d1,
              vVec: adj.dirOut1,
              zVec: adj.k1Out,
              origin: f1Origin,
              uvPts: [
                [0, u1StartInside],
                [0, f1ExtEnd],
                [adj.straight1, f1ExtEnd],
                [adj.straight1, u1StartInside],
              ],
              from: 0,
              height: T,
              tag: `${at}.${end}.f1lext`,
              names: {
                outer: [`${at}.${end}.ext0`, `${at}.${end}.end`, `${at}.${end}.tip`, `${at}.${end}.ext1`],
                bottom: inName,
                top: outName,
              },
            }));
          }
          const u1ClipLo = Math.min(u1StartInside, u1MinM) - 1;
          const u1ClipHi = Math.max(adj.curLegMaxU1, f1ExtEnd) + 2;
          const f1LegSlab = makeRightHandedPrism({
            uVec: adj.d1,
            vVec: adj.dirOut1,
            zVec: adj.k1Out,
            origin: f1Origin,
            uvPts: [
              [0, u1ClipLo],
              [0, u1ClipHi],
              [adj.straight1 + 2, u1ClipHi],
              [adj.straight1 + 2, u1ClipLo],
            ],
            from: -1,
            height: T + 2,
            tag: `${at}.${end}.f1mslab`,
          });
          const f1Corners: Point[] = [];
          for (const s1 of [0, adj.straight1 + 2]) {
            for (const u1 of [u1ClipLo, u1ClipHi]) {
              for (const t1 of [-1, T + 1]) {
                f1Corners.push(add(f1Origin, add(scale(adj.d1, s1), add(scale(adj.dirOut1, u1), scale(adj.k1Out, t1)))));
              }
            }
          }
          platePostCuts.push(makeMiterHalfSpace(nCut1, f1Corners, `${at}.${end}.f1mcut`, `${at}.${end}.f1.miter`, f1LegSlab));

          // 3. Extend F2 straight leg past the miter plane, then slice strictly inside s2 >= 0.
          const sOut2Bend = dirSign * zBendAtEnd;
          const sOut2Start = sOut2Bend - Math.min(1.5, Math.max(0.15, 0.5 * T), Math.max(0.15, 0.35 * (z1Bend - z0Bend)));
          const f2ExtEnd = sOut2MaxM + 1;
          if (f2ExtEnd > sOut2Bend + 1e-5 && straight2 > 1e-6 && f2ExtEnd > sOut2Start + 1e-5) {
            pieceAdds.push(makeRightHandedPrism({
              uVec: d2,
              vVec: dirOut2,
              zVec: k2Out,
              origin: pi2Base,
              uvPts: [
                [0, sOut2Start],
                [0, f2ExtEnd],
                [straight2, f2ExtEnd],
                [straight2, sOut2Start],
              ],
              from: 0,
              height: T,
              tag: `${at}.${end}.f2ext`,
              names: {
                outer: [`${at}.${end}.join`, `${at}.${end === 'lo' ? 'start' : 'end'}`, `${at}.tip`, `${at}.${end}.root`],
                bottom: `${at}.leg.inner`,
                top: `${at}.leg.outer`,
              },
            }));
          }
          const sOut2ClipLo = Math.min(sOut2Start, sOut2MinM) - 1;
          const sOut2ClipHi = Math.max(sOut2Bend, f2ExtEnd) + 2;
          const f2LegSlab = makeRightHandedPrism({
            uVec: d2,
            vVec: dirOut2,
            zVec: k2Out,
            origin: pi2Base,
            uvPts: [
              [0, sOut2ClipLo],
              [0, sOut2ClipHi],
              [straight2 + 2, sOut2ClipHi],
              [straight2 + 2, sOut2ClipLo],
            ],
            from: -1,
            height: T + 2,
            tag: `${at}.${end}.f2mslab`,
          });
          const f2Corners: Point[] = [];
          for (const s2 of [0, straight2 + 2]) {
            for (const u2 of [sOut2ClipLo, sOut2ClipHi]) {
              for (const t2 of [-1, T + 1]) {
                f2Corners.push(add(pi2Base, add(scale(d2, s2), add(scale(dirOut2, u2), scale(k2Out, t2)))));
              }
            }
          }
          pieceCuts.push(makeMiterHalfSpace(nCut2, f2Corners, `${at}.${end}.f2mcut`, `${at}.${end}.f2.miter`, f2LegSlab));

          ends.push({
            end,
            zBendEnd: zBendAtEnd,
            zLegEndAt0: dirSign * legStopM2(0, T / 2),
            zLegEndAtStraight: dirSign * legStopM2(straight2, T / 2),
            trimExtend,
            plateCuts,
            plateAdds,
            platePostCuts,
            pieceAdds,
            pieceCuts,
          });
          continue;
        }
      }
    }

    // ---- Modify existing F1 (on plate) at this corner ----
    // Bend cut on F1 for u1 ∈ [maxU1Bend, max(curBendMaxU1, u1Leg, cornerEnd) + 2] below s1 = 0 (strictly x1_rel >= 0).
    // Extending u1To past `dot(match.pEnd, adj.dirOut1)` also clears any residual pre-existing corner-relief sliver when thickness increases.
    const cornerEndU1 = dot(match.pEnd, adj.dirOut1);
    if (maxU1Bend < Math.max(adj.curBendMaxU1, cornerEndU1) - 1e-5) {
      const yBot1 = -T - 1;
      const xMax1 = adj.r1 + T + 2;
      const yTopAtXMax = adj.r1 - (xMax1 * adj.cos1) / adj.sin1;
      // Clip the radial bend-end ray against y = yBot1 when th1 < 90° so the cut polygon never crosses itself (#5620).
      const bendPoly: [number, number][] = adj.cos1 > 1e-9 && yTopAtXMax <= yBot1 + 1e-6
        ? [
            [0, yBot1],
            [(adj.r1 - yBot1) * (adj.sin1 / adj.cos1), yBot1],
            [0, adj.r1],
          ]
        : [
            [0, yBot1],
            [xMax1, yBot1],
            [xMax1, yTopAtXMax],
            [0, adj.r1],
          ];
      // Check orientation in (m1, n) along dirOut1:
      const u1From = maxU1Bend;
      const u1To = Math.max(adj.curBendMaxU1, u1Leg0, u1LegS, cornerEndU1) + 2;
      plateCuts.push(makeRightHandedPrism({
        uVec: adj.m1,
        vVec: n,
        zVec: adj.dirOut1,
        origin: adj.pTanBase1,
        uvPts: bendPoly,
        from: u1From - dot(adj.pTanBase1, adj.dirOut1),
        height: u1To - u1From,
        tag: `${at}.${end}.f1bcut`,
      }));
    }

    const minNeededU1 = Math.min(u1Leg0, u1LegS);
    const maxNeededU1 = Math.max(u1Leg0, u1LegS);
    if (minNeededU1 < adj.curLegMaxU1 - 1e-5) {
      // Cut F1 straight leg where it extends past u1Leg(s1), evaluating the miter line at the actual prism top sTop1.
      const sTop1 = adj.straight1 + 2;
      const u1LegAtTop = legStopU1(sTop1);
      const u1CutMax = Math.max(adj.curLegMaxU1, u1Leg0, u1LegS, u1LegAtTop) + 2;
      const polyS1U1: [number, number][] = [
        [0, u1Leg0],
        [0, u1CutMax],
        [sTop1, u1CutMax],
        [sTop1, u1LegAtTop],
      ];
      plateCuts.push(makeRightHandedPrism({
        uVec: adj.d1,
        vVec: adj.dirOut1,
        zVec: adj.k1Out,
        origin: sub(pi1Anchored, scale(adj.k1Out, dot(pi1Anchored, adj.k1Out) - dot(adj.pIn1, adj.k1Out))),
        uvPts: polyS1U1,
        from: -1,
        height: T + 2,
        tag: `${at}.${end}.f1lcut`,
      }));
    }

    if (maxNeededU1 > adj.curLegMaxU1 + 1e-5 && adj.straight1 > 1e-6) {
      // Extend F1 straight leg forward (primarily for bend-outside corners!).
      // Note: bend was trimmed to <= maxU1Bend, so anchor overlap cleanly inside remaining leg if needed.
      const u1StartInside = Math.max(adj.curMinU1 + 0.1, Math.min(adj.curLegMaxU1, maxU1Bend) - Math.min(1.5, Math.max(0.2, 0.25 * T)));
      const inName = adj.lInFace.name ?? `${at}.${end}.in`;
      const outName = adj.lOutFace.name ?? `${at}.${end}.out`;
      if (minNeededU1 >= u1StartInside + 1e-5) {
        plateAdds.push(makeRightHandedPrism({
          uVec: adj.d1,
          vVec: adj.dirOut1,
          zVec: adj.k1Out,
          origin: sub(pi1Anchored, scale(adj.k1Out, dot(pi1Anchored, adj.k1Out) - dot(adj.pIn1, adj.k1Out))),
          uvPts: [
            [0, u1StartInside],
            [0, u1Leg0],
            [adj.straight1, u1LegS],
            [adj.straight1, u1StartInside],
          ],
          from: 0,
          height: T,
          tag: `${at}.${end}.f1lext`,
          names: {
            outer: [`${at}.${end}.ext0`, `${at}.${end}.end`, `${at}.${end}.tip`, `${at}.${end}.ext1`],
            bottom: inName,
            top: outName,
          },
        }));
      }
    }

    // ---- Build extension / miter cut for new flange F2 leg ----
    const sOut2Bend = dirSign * zBendAtEnd;
    const minSOut2 = Math.min(sOut2Leg0, sOut2LegS);
    const maxSOut2 = Math.max(sOut2Leg0, sOut2LegS);
    const sOut2Start = sOut2Bend - Math.min(1.5, Math.max(0.15, 0.5 * T), Math.max(0.15, 0.35 * (z1Bend - z0Bend)));

    if (maxSOut2 > sOut2Bend + 1e-5) {
      if (minSOut2 >= sOut2Bend - 1e-5) {
        // Pure extension beyond zBendEnd.
        pieceAdds.push(makeRightHandedPrism({
          uVec: d2,
          vVec: dirOut2,
          zVec: k2Out,
          origin: pi2Base,
          uvPts: [
            [0, sOut2Start],
            [0, sOut2Leg0],
            [straight2, sOut2LegS],
            [straight2, sOut2Start],
          ],
          from: 0,
          height: T,
          tag: `${at}.${end}.f2ext`,
          names: {
            outer: [`${at}.${end}.join`, `${at}.${end === 'lo' ? 'start' : 'end'}`, `${at}.tip`, `${at}.${end}.root`],
            bottom: `${at}.leg.inner`,
            top: `${at}.leg.outer`,
          },
        }));
      } else {
        // One end extends (s=0) while upper tip (s=straight) tapers inside sOut2Bend (e.g. >90° inward bend).
        pieceAdds.push(makeRightHandedPrism({
          uVec: d2,
          vVec: dirOut2,
          zVec: k2Out,
          origin: pi2Base,
          uvPts: [
            [0, sOut2Start],
            [0, maxSOut2],
            [straight2, maxSOut2],
            [straight2, sOut2Start],
          ],
          from: 0,
          height: T,
          tag: `${at}.${end}.f2ext`,
          names: {
            outer: [`${at}.${end}.join`, `${at}.${end === 'lo' ? 'start' : 'end'}`, `${at}.tip`, `${at}.${end}.root`],
            bottom: `${at}.leg.inner`,
            top: `${at}.leg.outer`,
          },
        }));
        const sTop2 = straight2 + 1;
        const sOut2LegAtTop = legStopSOut2(sTop2);
        const sOut2CutMax = Math.max(maxSOut2, sOut2LegAtTop) + 2;
        pieceCuts.push(makeRightHandedPrism({
          uVec: d2,
          vVec: dirOut2,
          zVec: k2Out,
          origin: pi2Base,
          uvPts: [
            [0, sOut2Leg0],
            [0, sOut2CutMax],
            [sTop2, sOut2CutMax],
            [sTop2, sOut2LegAtTop],
          ],
          from: -1,
          height: T + 2,
          tag: `${at}.${end}.f2mcut`,
        }));
      }
    } else if (minSOut2 < sOut2Bend - 1e-5) {
      // Miter cut inside bend stop (e.g. sharp inward bend).
      const sTop2 = straight2 + 1;
      const sOut2LegAtTop = legStopSOut2(sTop2);
      const sOut2CutMax = Math.max(sOut2Bend, sOut2Leg0, sOut2LegS, sOut2LegAtTop) + 2;
      pieceCuts.push(makeRightHandedPrism({
        uVec: d2,
        vVec: dirOut2,
        zVec: k2Out,
        origin: pi2Base,
        uvPts: [
          [0, sOut2Leg0],
          [0, sOut2CutMax],
          [sTop2, sOut2CutMax],
          [sTop2, sOut2LegAtTop],
        ],
        from: -1,
        height: T + 2,
        tag: `${at}.${end}.f2mcut`,
      }));
    }

    ends.push({
      end,
      zBendEnd: zBendAtEnd,
      zLegEndAt0,
      zLegEndAtStraight,
      trimExtend,
      plateCuts,
      plateAdds,
      pieceAdds,
      pieceCuts,
    });
  }

  if (!(z1Bend - z0Bend > 1e-6)) {
    fail('PARAMETER', `[BEND_DOES_NOT_FIT] closed-corner clearance leaves no valid bend span along the edge (${+(z1Bend - z0Bend).toFixed(6)} mm)`);
  }

  return {
    ends,
    z0Bend,
    z1Bend,
    z0Trim,
    z1Trim,
    ...(overlap.mode !== undefined || inheritedMode ? { effectiveMode, effectiveGap: gap, ...(effectiveMode === 'partial' ? { effectiveRatio: ratio } : {}) } : {}),
  };
}
