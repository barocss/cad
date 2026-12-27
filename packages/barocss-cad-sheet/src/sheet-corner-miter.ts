import type { BrepAffine, BrepFace, ProfileSegmentInput, Point } from '@barocss/cad/plugin';
import { add, cross, dot, len, scale, sub, unit } from '@barocss/cad/plugin';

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

/** Build an affine prism spec from 3 orthogonal basis axes (X, Y, Z) with origin O. */
export function makePrismSpec(params: {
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

export function makeRightHandedPrism(params: {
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

export interface MiterCornerAdjView {
  readonly k1Out: Point;
  readonly pIn1: Point;
  readonly dirOut1: Point;
  readonly d1: Point;
  readonly m1: Point;
  readonly r1: number;
  readonly sin1: number;
  readonly cos1: number;
  readonly straight1: number;
  readonly pTanBase1: Point;
  readonly curBendMaxU1: number;
  readonly curLegMaxU1: number;
  readonly curMinU1: number;
  readonly lInFace: BrepFace;
  readonly lOutFace: BrepFace;
}

/**
 * Builds symmetric 3D thickness-bevel miter corner operations (`#5620`) so two same-base flanges
 * meet along their exact bisecting outer-face plane with uniform perpendicular clearance `gap`.
 * Returns `null` when the two leg normals are parallel or degenerate.
 */
export function buildMiterCornerEnd(params: {
  readonly at: string;
  readonly end: 'lo' | 'hi';
  readonly dirSign: 1 | -1;
  readonly pEnd: Point;
  readonly n: Point;
  readonly T: number;
  readonly gap: number;
  readonly straight2: number;
  readonly pi2Base: Point;
  readonly d2: Point;
  readonly dirOut2: Point;
  readonly k2Out: Point;
  readonly pi1Anchored: Point;
  readonly maxU1Bend: number;
  readonly zBendAtEnd: number;
  readonly z0Bend: number;
  readonly z1Bend: number;
  readonly trimExtend: number;
  readonly adj: MiterCornerAdjView;
}): PlannedCornerEnd | null {
  const {
    at, end, dirSign, pEnd, n, T, gap, straight2,
    pi2Base, d2, dirOut2, k2Out, pi1Anchored,
    maxU1Bend, zBendAtEnd, z0Bend, z1Bend, trimExtend, adj,
  } = params;

  const diffK = sub(adj.k1Out, k2Out);
  const diffLen = len(diffK);
  if (!(diffLen > 1e-4)) return null;

  const nCut2 = scale(diffK, 1 / diffLen); // outward from F2 toward F1 across bisecting outer-face miter plane
  const nCut1 = scale(nCut2, -1);          // outward from F1 toward F2
  const denomM2 = dot(dirOut2, nCut2);
  const denomM1 = dot(adj.dirOut1, nCut1);
  if (!(Math.abs(denomM2) > 1e-4) || !(Math.abs(denomM1) > 1e-4)) return null;

  // Any point satisfying dot(p - pIn1, k1Out) === dot(p - pi2Base, k2Out) lies on the exact bisecting miter plane.
  const pMiter = scale(nCut2, (dot(adj.pIn1, adj.k1Out) - dot(pi2Base, k2Out)) / diffLen);
  const halfGap = 0.5 * gap;

  const makeMiterHalfSpace = (
    nCut: Point,
    refCorners: readonly Point[],
    tag: string,
    miterName: string,
    clip: CornerPrismSpec,
  ): CornerPrismSpec => {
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

  const plateCuts: CornerPrismSpec[] = [];
  const plateAdds: CornerPrismSpec[] = [];
  const platePostCuts: CornerPrismSpec[] = [];
  const pieceAdds: CornerPrismSpec[] = [];
  const pieceCuts: CornerPrismSpec[] = [];

  // 1. Cut F1 bend back cleanly to maxU1Bend.
  const cornerEndU1M = dot(pEnd, adj.dirOut1);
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

  return {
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
  };
}
