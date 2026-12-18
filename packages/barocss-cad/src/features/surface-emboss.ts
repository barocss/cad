import { curveDomain, curveEvaluator, evaluateCurve, validateSurface } from '../core/math.js';
import { SpatialVertexIndex27 } from '../core/spatial-vertex-welder.js';
import { add, cross, dist, dot, len, scale, sub, unit } from '../core/vec3.js';
import { nurbsOf, to2, to3, type GFace, type P3, type Surf } from '../brep/analytic-surface.js';
import { curve2, curve3, facesOf, maxInputTolerance, regionRings, stitch, type FrozenFace, type Piece } from '../brep/analytic-boolean.js';
import { checkBrep, isFacetFace, type Brep } from '../brep/brep-core.js';
import { attachOperationLineage } from '../brep/brep-lineage.js';
import { curveFaceRegions, locateInRegion, regionArea, regionInteriorPoint, segAt as segAt2, type CurveRegion2, type CurveSegment2, type XY } from '../brep/curved-arrangement.js';
import { curveReversed } from '../nurbs/curves/curve-segment.js';
import { booleanTolerancesMM, linearToleranceMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';
import { buildEmbossWrapChart, resolveEmbossWrapFaces, transformWrapPoint2D, validateEmbossWrapPlacement, validateWrappedProfilesInTrimmedFaces, type EmbossWrapSketchPlaneHint, type NormalizedEmbossWrapPlacement } from '../brep/emboss-wrap.js';
import { orthonormalBasis, ProjectCurveError, resolveTargetFaces, smoothSpansOf, type TargetFace } from './project-curve.js';
import { SurfaceEmbossError, type SurfaceEmbossRing, type SurfaceEmbossInput, type SurfaceEmbossResult, TRACE_SAMPLES, BISECTION_STEPS, type PairedCutPiece, point3DistSq, checkPolylineSelfIntersection, fitPairedCubicPieces, safeSurfaceNormalOutward, buildAnalyticOrFittedOffsetSurf, subdivideInteriorCell } from './surface-emboss-projection.js';
import { checkOffsetCurvatureAndClearance, findSeamEdgePoint, splitInteriorTJunctions, checkOffsetBoundarySelfIntersection } from './surface-emboss-trimming.js';
import { checkEmbossMeshSelfIntersection, projectAndFitRings, buildRing2DAdapter } from './surface-emboss-solidify.js';
export { type SurfaceEmbossMode, type SurfaceEmbossProjection, type SurfaceEmbossRefusal, type SurfaceEmbossErrorCode, SurfaceEmbossError, type SurfaceEmbossRing, type SurfaceEmbossInput, type SurfaceEmbossReport, type SurfaceEmbossResult } from './surface-emboss-projection.js';

/**
 * Isometric developable unroll wrapping (`projection: 'wrap'`) onto single planes, partial/full
 * cylinders, cones, or G1-continuous `planar <-> cylindrical <-> planar` tangent chains (#3909).
 */
function wrapAndFitRings(
  brep: Brep,
  rings: readonly SurfaceEmbossRing[],
  targets: readonly TargetFace[],
  placement: NormalizedEmbossWrapPlacement,
  sketchPlane: EmbossWrapSketchPlaneHint | undefined,
  signedDepth: number,
  wantsOffset: boolean,
  opId: string,
  fitTol: number,
  traceTol: number,
  allBaseFaces: readonly GFace[],
  brepFaceIndexOfTarget: readonly number[],
): { readonly perFaceCuts: Map<number, { readonly seg: CurveSegment2; readonly inward: boolean; readonly piece: PairedCutPiece }[]> } {
  const chartRes = buildEmbossWrapChart(brep, brepFaceIndexOfTarget, allBaseFaces, {
    tolerance: traceTol,
    sketchPlane,
  });
  if (!chartRes.ok) {
    const refusal = chartRes.code === 'EMBOSS_WRAP_UNSUPPORTED_FACE' ? 'CAPABILITY' : 'GEOMETRY';
    throw new SurfaceEmbossError(refusal, chartRes.code, chartRes.message);
  }
  const chart = chartRes.chart;
  const effectivePlacement: NormalizedEmbossWrapPlacement =
    chart.periodicS !== null && chart.periodicS > 1e-9 && Math.abs(placement.offsetX) >= chart.periodicS
      ? {
          ...placement,
          offsetX: placement.offsetX - Math.round(placement.offsetX / chart.periodicS) * chart.periodicS,
          isIdentity: false,
        }
      : placement;
  const rings2D = rings.map((r, ri) => buildRing2DAdapter(r, ri, sketchPlane));

  // Upfront exact trimmed-outer + inner-hole containment validation BEFORE any fitting/mutation
  const valid = validateWrappedProfilesInTrimmedFaces(brep, chart, rings2D, allBaseFaces, effectivePlacement, {
    tolerance: traceTol,
  });
  if (!valid.ok) {
    const f = valid.failure;
    const refusal = f.code === 'EMBOSS_WRAP_INVALID_INPUT' ? 'INPUT' : 'GEOMETRY';
    throw new SurfaceEmbossError(refusal, f.code, `${f.detail} ${f.hint}`);
  }

  const targetIdxByBrepFace = new Map<number, number>();
  brepFaceIndexOfTarget.forEach((bi, tIdx) => targetIdxByBrepFace.set(bi, tIdx));

  const perFaceCuts = new Map<number, { readonly seg: CurveSegment2; readonly inward: boolean; readonly piece: PairedCutPiece }[]>();
  const sampledPolylines: Point[][] = [];
  const gapLimit = Math.max(0.05, traceTol * 50);

  for (let ri = 0; ri < rings.length; ri++) {
    const ring = rings[ri];
    const r2 = rings2D[ri];
    const smoothSpans = smoothSpansOf(ring.curve);
    const ringPoly: Point[] = [];
    const eval2 = (t: number): XY => transformWrapPoint2D(r2.evaluate2D(t), effectivePlacement);

    const spanRecords: {
      stripIndex: number;
      tfIndex: number;
      tStart: number;
      tEnd: number;
      startPt: Point;
      endPt: Point;
    }[] = [];

    let prevStrip = -1;
    for (let si = 0; si < smoothSpans.length; si++) {
      const sp = smoothSpans[si];
      const N = TRACE_SAMPLES;
      const ts = new Array<number>(N + 1);
      const evals = new Array<ReturnType<typeof chart.evaluate>>(N + 1);
      for (let i = 0; i <= N; i++) {
        const t = i === N ? sp.t1 : sp.t0 + ((sp.t1 - sp.t0) * i) / N;
        ts[i] = t;
        const sv = eval2(t);
        const h = chart.evaluate(sv[0], sv[1], prevStrip);
        if (!h) {
          throw new SurfaceEmbossError(
            'GEOMETRY',
            'EMBOSS_WRAP_OUT_OF_BOUNDS',
            `Profile "${r2.id}" leaves the wrap chart boundary during curve tracing.`,
          );
        }
        evals[i] = h;
        prevStrip = h.stripIndex;
      }

      let runStartT = ts[0];
      let runStartEval = evals[0]!;
      for (let i = 0; i < N; i++) {
        const a = evals[i]!;
        const b = evals[i + 1]!;
        if (a.stripIndex !== b.stripIndex) {
          let loT = ts[i], loE = a;
          let hiT = ts[i + 1], hiE = b;
          for (let step = 0; step < BISECTION_STEPS; step++) {
            const midT = 0.5 * (loT + hiT);
            const svMid = eval2(midT);
            const hMid = chart.evaluate(svMid[0], svMid[1], -1);
            if (!hMid) {
              throw new SurfaceEmbossError(
                'GEOMETRY',
                'EMBOSS_WRAP_OUT_OF_BOUNDS',
                `Profile "${r2.id}" exits target chain at seam transition.`,
              );
            }
            if (hMid.stripIndex === loE.stripIndex) { loT = midT; loE = hMid; }
            else { hiT = midT; hiE = hMid; }
          }
          const avgPt: Point = [
            0.5 * (loE.point[0] + hiE.point[0]),
            0.5 * (loE.point[1] + hiE.point[1]),
            0.5 * (loE.point[2] + hiE.point[2]),
          ];
          const seamPt = findSeamEdgePoint(
            brep,
            brep.faces[loE.brepFaceIndex].id,
            brep.faces[hiE.brepFaceIndex].id,
            avgPt,
            gapLimit,
          );
          const sharedPt = seamPt ?? avgPt;
          const tfIdxA = targetIdxByBrepFace.get(runStartEval.brepFaceIndex);
          if (tfIdxA === undefined) {
            throw new SurfaceEmbossError('GEOMETRY', 'EMBOSS_WRAP_TANGENT_CHAIN_BROKEN', 'Internal strip target face lookup failed.');
          }
          spanRecords.push({
            stripIndex: runStartEval.stripIndex,
            tfIndex: tfIdxA,
            tStart: runStartT,
            tEnd: loT,
            startPt: runStartEval.point,
            endPt: sharedPt,
          });
          runStartT = hiT;
          runStartEval = { ...hiE, point: sharedPt };
        }
      }
      const tfIdxEnd = targetIdxByBrepFace.get(runStartEval.brepFaceIndex);
      if (tfIdxEnd === undefined) {
        throw new SurfaceEmbossError('GEOMETRY', 'EMBOSS_WRAP_TANGENT_CHAIN_BROKEN', 'Internal strip target face lookup failed.');
      }
      spanRecords.push({
        stripIndex: runStartEval.stripIndex,
        tfIndex: tfIdxEnd,
        tStart: runStartT,
        tEnd: ts[N],
        startPt: runStartEval.point,
        endPt: evals[N]!.point,
      });
    }

    if (spanRecords.length > 0) {
      const avgClosed: Point = [
        0.5 * (spanRecords[0].startPt[0] + spanRecords[spanRecords.length - 1].endPt[0]),
        0.5 * (spanRecords[0].startPt[1] + spanRecords[spanRecords.length - 1].endPt[1]),
        0.5 * (spanRecords[0].startPt[2] + spanRecords[spanRecords.length - 1].endPt[2]),
      ];
      const f0 = targets[spanRecords[0].tfIndex].face.id;
      const fLast = targets[spanRecords[spanRecords.length - 1].tfIndex].face.id;
      const closedPt = f0 !== fLast
        ? (findSeamEdgePoint(brep, f0, fLast, avgClosed, gapLimit) ?? avgClosed)
        : avgClosed;
      spanRecords[0] = { ...spanRecords[0], startPt: closedPt };
      spanRecords[spanRecords.length - 1] = { ...spanRecords[spanRecords.length - 1], endPt: closedPt };
    }

    const [rDom0, rDom1] = r2.domain;
    const minSpanLen = Math.max(1e-6, 1e-5 * (rDom1 - rDom0));
    const filteredSpans: typeof spanRecords = [];
    for (let k = 0; k < spanRecords.length; k++) {
      const rec = spanRecords[k];
      if (rec.tEnd - rec.tStart > minSpanLen) {
        if (filteredSpans.length && dist(filteredSpans[filteredSpans.length - 1].endPt, rec.startPt) <= gapLimit) {
          const junction: Point = [
            0.5 * (filteredSpans[filteredSpans.length - 1].endPt[0] + rec.startPt[0]),
            0.5 * (filteredSpans[filteredSpans.length - 1].endPt[1] + rec.startPt[1]),
            0.5 * (filteredSpans[filteredSpans.length - 1].endPt[2] + rec.startPt[2]),
          ];
          filteredSpans[filteredSpans.length - 1] = { ...filteredSpans[filteredSpans.length - 1], endPt: junction };
          filteredSpans.push({ ...rec, startPt: junction });
        } else {
          filteredSpans.push(rec);
        }
      } else if (filteredSpans.length > 0) {
        filteredSpans[filteredSpans.length - 1] = { ...filteredSpans[filteredSpans.length - 1], endPt: rec.endPt };
      } else if (k + 1 < spanRecords.length) {
        spanRecords[k + 1] = { ...spanRecords[k + 1], startPt: rec.startPt };
      }
    }

    for (let k = 0; k < filteredSpans.length; k++) {
      const rec = filteredSpans[k];
      const strip = chart.strips[rec.stripIndex];
      const tf = targets[rec.tfIndex];
      const gf = allBaseFaces[brepFaceIndexOfTarget[rec.tfIndex]];
      const tLen = rec.tEnd - rec.tStart;

      const spanPeriodShift = chart.periodicS !== null && chart.periodicS > 1e-9
        ? Math.round((eval2(0.5 * (rec.tStart + rec.tEnd))[0] - 0.5 * (strip.sMin + strip.sMax)) / chart.periodicS) * chart.periodicS
        : 0;

      const evalStripDirect = (t: number) => {
        const sv = eval2(t);
        return strip.to3D(sv[0] - spanPeriodShift, sv[1]);
      };

      const rawStart = evalStripDirect(rec.tStart);
      const rawEnd = evalStripDirect(rec.tEnd);
      const deltaStart = sub(rec.startPt, rawStart.point);
      const deltaEnd = sub(rec.endPt, rawEnd.point);

      const evalAt = (t: number) => {
        const u = Math.min(1, Math.max(0, (t - rec.tStart) / tLen));
        const res = evalStripDirect(t);
        const blend: Point = [
          deltaStart[0] * (1 - u) + deltaEnd[0] * u,
          deltaStart[1] * (1 - u) + deltaEnd[1] * u,
          deltaStart[2] * (1 - u) + deltaEnd[2] * u,
        ];
        const p = u <= 1e-12 ? rec.startPt : u >= 1 - 1e-12 ? rec.endPt : add(res.point, blend);
        const pOff = wantsOffset ? add(p, scale(res.normal, signedDepth)) : null;
        return { p, pOff };
      };

      const pieces = fitPairedCubicPieces(evalAt, rec.tStart, rec.tEnd, fitTol, `${opId}_wrap_r${ri}_k${k}`, false);

      for (let pi = 0; pi < pieces.length; pi++) {
        const piece = pieces[pi];
        const forwardCurve = piece.baseCurve;
        let baseCurve = forwardCurve;
        if (dist(evaluateCurve(baseCurve, 0), evaluateCurve(baseCurve, 1)) <= traceTol
          && dist(evaluateCurve(baseCurve, 0), evaluateCurve(baseCurve, 0.5)) <= traceTol) {
          continue;
        }
        const fwdEv = curveEvaluator(forwardCurve);
        for (let s = 0; s < 12; s++) ringPoly.push(fwdEv(s / 12));
        if (k === filteredSpans.length - 1 && pi === pieces.length - 1) ringPoly.push(fwdEv(1));

        // Orient cut curve so material is always on the LEFT relative to outward normal (M_in = N_out x T)
        const tMid = 0.5 * (piece.tStart + piece.tEnd);
        const midRes = evalStripDirect(tMid);
        let flipOrientation = false;
        if (r2.inwardPointAt2D) {
          const inSV = transformWrapPoint2D(r2.inwardPointAt2D(tMid), effectivePlacement);
          const inPt3 = strip.to3D(inSV[0] - spanPeriodShift, inSV[1]).point;
          const p0 = evaluateCurve(baseCurve, 0.45);
          const p1 = evaluateCurve(baseCurve, 0.55);
          const tang = sub(p1, p0);
          if (len(tang) > 1e-12) {
            const leftDir = cross(midRes.normal, unit(tang));
            if (dot(sub(inPt3, midRes.point), leftDir) < 0) flipOrientation = true;
          }
        }
        if (flipOrientation) {
          baseCurve = curveReversed(baseCurve);
        }

        const tag = `embcut:${ri}:${k}:${pi}`;
        const seg = curve2(gf, curve3(baseCurve, true), fitTol, tag);
        const s0 = segAt2(seg, 0), s1 = segAt2(seg, 1);
        const list = perFaceCuts.get(rec.tfIndex) ?? [];
        const baseAt = curveEvaluator(baseCurve);
        const normalAt = (u: number) => {
          const pt = baseAt(u);
          if (gf.surf.kind === 'plane') return gf.surf.n;
          if (gf.surf.kind === 'cylinder') {
            const rel = sub(pt, gf.surf.c);
            const rad = sub(rel, scale(gf.surf.a, dot(rel, gf.surf.a)));
            return scale(unit(rad), gf.surf.s);
          }
          const uv2 = to2(gf, pt);
          const nS = gf.surf;
          return safeSurfaceNormalOutward(tf, uv2[0] / nS.ku, uv2[1] / nS.kv);
        };

        list.push({
          seg,
          inward: true,
          piece: {
            faceIndex: rec.tfIndex,
            baseCurve,
            uvStart: s0,
            uvEnd: s1,
            uvFn: (u: number) => seg.kind === 'curve' ? seg.f(seg.t0 + (seg.t1 - seg.t0) * u) : segAt2(seg, u),
            baseAt,
            normalAt,
            tag,
          },
        });
        perFaceCuts.set(rec.tfIndex, list);
      }
    }
    if (ringPoly.length >= 4) sampledPolylines.push(ringPoly);
  }

  if (checkPolylineSelfIntersection(sampledPolylines, Math.max(1e-5, fitTol * 10))) {
    throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_SELF_INTERSECT', 'wrapped profile crosses or pinches itself on target surface.');
  }

  return { perFaceCuts };
}

/** Build a ruled side wall NURBS piece W(u,v) = (1-v) cBase(u) + v cOff(u) with exact boundary curves. */
function buildRuledWallPiece(
  cBase: Curve,
  cOff: Curve,
  wallFaceName: string,
  wallSurfaceId: string,
  tol: number,
): Piece {
  // Both cBase and cOff must share identical knots/degree/pole-count over [0, 1]
  const degU = cBase.degree;
  const knotsU = [...cBase.knots];
  const cpU = cBase.controlPoints;
  const cpOff = cOff.controlPoints;
  const wallSurf: Surface = {
    kind: 'surface',
    id: `${wallSurfaceId}_s`,
    degreeU: degU,
    degreeV: 1,
    knotsU,
    knotsV: [0, 0, 1, 1],
    controlPoints: cpU.map((p, idx) => [p, cpOff[idx]]),
    weights: cpU.map((_, idx) => [cBase.weights[idx] ?? 1, cOff.weights[idx] ?? 1]),
  };
  validateSurface(wallSurf);

  const wNurbs = nurbsOf(wallSurf, 1);
  const ku = wNurbs.ku, kv = wNurbs.kv;
  const evBase = curveEvaluator(cBase);
  const cOffRev = curveReversed(cOff);
  const evOffRev = curveEvaluator(cOffRev);
  const [b0, b1] = curveDomain(cBase);
  const [or0, or1] = curveDomain(cOffRev);

  const w00: XY = [0, 0], w10: XY = [ku, 0], w11: XY = [ku, kv], w01: XY = [0, kv];
  const segBottom = {
    kind: 'curve' as const,
    f: (t: number): XY => [t * ku, 0],
    t0: 0, t1: 1,
    src: (t: number) => evBase(b0 + (b1 - b0) * t),
    srcCurve: cBase,
  } as CurveSegment2;
  const segRight: CurveSegment2 = { kind: 'line', a: w10, b: w11 };
  const segTop = {
    kind: 'curve' as const,
    f: (t: number): XY => [(1 - t) * ku, kv],
    t0: 0, t1: 1,
    src: (t: number) => evOffRev(or0 + (or1 - or0) * t),
    srcCurve: cOffRev,
  } as CurveSegment2;
  const segLeft: CurveSegment2 = { kind: 'line', a: w01, b: w00 };

  const region: CurveRegion2 = { outer: [segBottom, segRight, segTop, segLeft], holes: [] };
  const pts = [evBase(b0), evBase(b1), evOffRev(or0), evOffRev(or1)];
  const minP: P3 = [Infinity, Infinity, Infinity], maxP: P3 = [-Infinity, -Infinity, -Infinity];
  for (const p of pts) for (let d = 0; d < 3; d++) {
    if (p[d] < minP[d]) minP[d] = p[d];
    if (p[d] > maxP[d]) maxP[d] = p[d];
  }
  const pad = tol * 10;
  const gface: GFace = {
    solid: 0,
    surf: wNurbs,
    region,
    out: 1,
    min: [minP[0] - pad, minP[1] - pad, minP[2] - pad],
    max: [maxP[0] + pad, maxP[1] + pad, maxP[2] + pad],
    name: wallFaceName,
    cuts: [],
    id: wallSurfaceId,
  };
  return { face: gface, region, out: 1, key: to3(gface, [0.5 * ku, 0.5 * kv]) };
}

interface FittedEdgeSegmentSplit {
  readonly tStart: number;
  readonly tEnd: number;
  readonly offCurve: Curve;
}

/** Transform a base region on `origSurf` to its lifted offset `GFace`, rewriting cut/seam edges cleanly to exact fitted offset curves. */
function liftRegionToOffsetFace(
  region: CurveRegion2,
  origFace: GFace,
  offGFace: GFace,
  map2d: (xy: XY) => XY,
  segSplitMap: ReadonlyMap<CurveSegment2, readonly FittedEdgeSegmentSplit[]>,
  signedDepth: number,
  tf: TargetFace,
  fitTol: number,
  opId: string,
  cellPrefix: string,
): CurveRegion2 {
  const segToOffList = (seg: CurveSegment2, idx: number): CurveSegment2[] => {
    const tag = seg.tag ?? '';
    const preSplit = segSplitMap.get(seg);
    if (preSplit && preSplit.length) {
      return preSplit.map((sp) => {
        const offC = sp.offCurve;
        const evOff = curveEvaluator(offC);
        const [d0, d1] = curveDomain(offC);
        const span = d1 - d0;
        return {
          kind: 'curve',
          f: (t: number) => map2d(segAt2(seg, sp.tStart + (sp.tEnd - sp.tStart) * ((t - d0) / span))),
          t0: d0, t1: d1,
          tag,
          src: evOff,
          srcCurve: offC,
        } as CurveSegment2;
      });
    }

    if (seg.kind === 'line') {
      if (offGFace.surf.kind === 'plane' || offGFace.surf.kind === 'cylinder') {
        return [{ kind: 'line', a: map2d(seg.a), b: map2d(seg.b), ...(tag ? { tag } : {}) }];
      }
      // Collapsed 0-length NURBS pole edge stays degenerate line
      const p0 = to3({ surf: origFace.surf }, seg.a), p1 = to3({ surf: origFace.surf }, seg.b);
      if (dist(p0, p1) <= fitTol) {
        return [{ kind: 'line', a: map2d(seg.a), b: map2d(seg.b), ...(tag ? { tag } : {}) }];
      }
    }

    if (seg.kind === 'arc' && offGFace.surf.kind === 'plane') {
      return [{ ...seg, c: map2d(seg.c) }];
    }

    const fits = fitPairedCubicPieces((t) => {
      const xy = segAt2(seg, t);
      let n: Point;
      if (origFace.surf.kind === 'plane') {
        n = origFace.surf.n;
      } else if (origFace.surf.kind === 'cylinder') {
        const pt = to3({ surf: origFace.surf }, xy);
        const rel = sub(pt, origFace.surf.c);
        n = scale(unit(sub(rel, scale(origFace.surf.a, dot(rel, origFace.surf.a)))), origFace.surf.s);
      } else {
        const origN = origFace.surf as Extract<Surf, { kind: 'nurbs' }>;
        n = safeSurfaceNormalOutward(tf, xy[0] / origN.ku, xy[1] / origN.kv);
      }
      const p = to3({ surf: origFace.surf }, xy);
      return { p: add(p, scale(n, signedDepth)), pOff: null };
    }, 0, 1, fitTol, `${opId}_${cellPrefix}_seg_${idx}`);

    return fits.map((sp) => ({
      kind: 'curve',
      f: (t: number) => map2d(segAt2(seg, sp.tStart + (sp.tEnd - sp.tStart) * t)),
      t0: 0, t1: 1,
      tag,
      src: curveEvaluator(sp.baseCurve),
      srcCurve: sp.baseCurve,
    } as CurveSegment2));
  };

  return {
    outer: region.outer.flatMap((s, i) => segToOffList(s, i)),
    holes: region.holes.map((h, hi) => h.flatMap((s, si) => segToOffList(s, 1000 + hi * 100 + si))),
  };
}

/**
 * Conformal projection + Emboss / Deboss / Split-Face onto curved analytic and freeform B-rep faces.
 */
export function surfaceEmbossOperation(input: SurfaceEmbossInput): SurfaceEmbossResult {
  const opId = input.id ?? 'surface_emboss';
  const { brep, faces: rawFaceRefs, rings, mode, depth, projection } = input;

  if (mode !== 'emboss' && mode !== 'deboss' && mode !== 'split-face') {
    throw new SurfaceEmbossError('INPUT', 'SURFACE_EMBOSS_INPUT', 'mode must be "emboss", "deboss", or "split-face".');
  }
  if (projection !== 'along-direction' && projection !== 'closest-point' && projection !== 'wrap') {
    throw new SurfaceEmbossError('INPUT', 'SURFACE_EMBOSS_DIRECTION', 'projection must be "along-direction", "closest-point", or "wrap".');
  }
  const placementRes = validateEmbossWrapPlacement({
    offsetX: input.offsetX,
    offsetY: input.offsetY,
    rotationDeg: input.rotationDeg,
  });
  if (!placementRes.ok) {
    throw new SurfaceEmbossError('INPUT', placementRes.code, placementRes.message);
  }
  const placement = placementRes.value;
  if (projection !== 'wrap' && !placement.isIdentity) {
    throw new SurfaceEmbossError(
      'INPUT',
      'EMBOSS_WRAP_INVALID_INPUT',
      'offsetX/offsetY/rotationDeg on surfaceEmbossOperation requires projection: "wrap" (pre-transform rings in sketch space for other projection modes).',
    );
  }
  if (mode !== 'split-face' && (typeof depth !== 'number' || !Number.isFinite(depth) || depth <= 1e-4)) {
    throw new SurfaceEmbossError('INPUT', 'SURFACE_EMBOSS_INPUT', 'depth must be a positive finite distance (> 1e-4 mm).');
  }
  if (brep.bodies.some(b => b.kind !== 'solid') || brep.shells.some(s => !s.closed) || !brep.faces.length) {
    throw new SurfaceEmbossError('INPUT', 'SURFACE_EMBOSS_INPUT', 'target body must be a non-empty closed solid.');
  }
  if (brep.faces.some(isFacetFace)) {
    throw new SurfaceEmbossError('CAPABILITY', 'SURFACE_EMBOSS_UNSUPPORTED_FACE', 'faceted mesh faces are not supported.');
  }
  if (!Array.isArray(rings) || !rings.length) {
    throw new SurfaceEmbossError('INPUT', 'SURFACE_EMBOSS_INPUT', 'provide at least one closed profile ring.');
  }

  let scaleMM = 1;
  for (const v of brep.vertices) for (const x of v.point) scaleMM = Math.max(scaleMM, Math.abs(x));
  const tols = booleanTolerancesMM(scaleMM);
  const baseTol = tols.baseTol;
  const edgeFitTol = input.tolerance ? Math.min(tols.edgeFitTol, input.tolerance) : tols.edgeFitTol;
  const traceTol = Math.max(1e-4, linearToleranceMM(scaleMM) * 10);
  const allBaseFaces = facesOf(brep, 0, baseTol);

  let faceRefs: readonly string[] = rawFaceRefs ?? [];
  let tangentChainExpanded = false;
  let inferredTargetFace = false;

  if (projection === 'wrap' || input.tangentChain || faceRefs.length === 0) {
    const resolvedRes = resolveEmbossWrapFaces(
      brep,
      faceRefs.length > 0 ? faceRefs : undefined,
      {
        tangentChain: Boolean(input.tangentChain),
        sketchPlane: input.sketchPlane,
        tolerance: traceTol,
      },
      allBaseFaces,
    );
    if (!resolvedRes.ok) {
      const refusal = resolvedRes.code === 'EMBOSS_WRAP_UNSUPPORTED_FACE' ? 'CAPABILITY' : 'INPUT';
      throw new SurfaceEmbossError(refusal, resolvedRes.code, resolvedRes.message);
    }
    faceRefs = resolvedRes.resolved.faceNames;
    tangentChainExpanded = resolvedRes.resolved.tangentChainExpanded;
    inferredTargetFace = resolvedRes.resolved.inferred;
  }

  let targets: TargetFace[];
  try {
    targets = resolveTargetFaces(brep, faceRefs);
  } catch (e) {
    if (e instanceof ProjectCurveError) {
      if (e.code === 'PROJECT_CURVE_UNSUPPORTED_FACE') {
        throw new SurfaceEmbossError('CAPABILITY', 'SURFACE_EMBOSS_UNSUPPORTED_FACE', e.message);
      }
      throw new SurfaceEmbossError(e.refusal, 'SURFACE_EMBOSS_FACES', e.message);
    }
    throw e;
  }

  let dir: Point | null = null;
  let basisFrame: { readonly e1: Point; readonly e2: Point } | null = null;
  if (projection === 'along-direction') {
    if (!input.direction || input.direction.length !== 3 || input.direction.some(v => typeof v !== 'number' || !Number.isFinite(v))) {
      throw new SurfaceEmbossError('INPUT', 'SURFACE_EMBOSS_DIRECTION', 'direction must be a finite 3D vector.');
    }
    const dl = len(input.direction);
    if (!(dl > 1e-9)) {
      throw new SurfaceEmbossError('INPUT', 'SURFACE_EMBOSS_DIRECTION', 'direction vector cannot be zero length.');
    }
    dir = scale(input.direction, 1 / dl);
    basisFrame = orthonormalBasis(dir);
  }

  const wantsOffset = mode !== 'split-face';
  const sigma = mode === 'emboss' ? 1 : -1;
  const signedDepth = wantsOffset ? sigma * depth : 0;

  const targetFaceIndices = targets.map(tf => brep.faces.indexOf(tf.face));
  const targetFaceIndexSet = new Set(targetFaceIndices);
  const allSolidTargets = resolveTargetFaces(brep, brep.faces.map(f => f.id));
  const targetFaceIdSet = new Set(targets.map(t => t.face.id));
  const targetVertexIdSet = new Set<string>();
  {
    const loopMap = new Map(brep.loops.map(l => [l.id, l]));
    const coedgeMap = new Map(brep.coedges.map(c => [c.id, c]));
    const edgeMap = new Map(brep.edges.map(e => [e.id, e]));
    for (const tf of targets) {
      for (const lid of tf.face.loops) {
        const lp = loopMap.get(lid);
        if (!lp) continue;
        for (const cid of lp.coedges) {
          const ce = coedgeMap.get(cid);
          const ed = ce ? edgeMap.get(ce.edge) : undefined;
          if (ed) {
            targetVertexIdSet.add(ed.vertices[0]);
            targetVertexIdSet.add(ed.vertices[1]);
          }
        }
      }
    }
  }

  const { perFaceCuts } = projection === 'wrap'
    ? wrapAndFitRings(
        brep, rings, targets, placement, input.sketchPlane, signedDepth, wantsOffset,
        opId, edgeFitTol, traceTol, allBaseFaces, targetFaceIndices,
      )
    : projectAndFitRings(
        brep, rings, targets, projection, dir, basisFrame, signedDepth, wantsOffset,
        opId, edgeFitTol, traceTol, allBaseFaces, targetFaceIndexSet.size ? targetFaceIndices : [],
      );

  // Split every target face in its 2D parameter domain and classify interior vs exterior sub-regions
  interface ClassifiedSubRegion {
    readonly tfIdx: number;
    readonly brepIdx: number;
    readonly region: CurveRegion2;
    readonly key: P3;
    kind: 'interior' | 'exterior' | 'unknown';
  }

  const allTargetSubRegions: ClassifiedSubRegion[] = [];
  const cutEdgeByTag = new Map<string, PairedCutPiece>();

  for (let tIdx = 0; tIdx < targets.length; tIdx++) {
    const bIdx = targetFaceIndices[tIdx];
    const gf = allBaseFaces[bIdx];
    const cuts = perFaceCuts.get(tIdx);
    if (!cuts || !cuts.length) {
      const pin = regionInteriorPoint(gf.region);
      allTargetSubRegions.push({
        tfIdx: tIdx,
        brepIdx: bIdx,
        region: gf.region,
        key: pin ? to3(gf, pin) : [0, 0, 0],
        kind: 'exterior', // refined by seam flooding below if wholly surrounded
      });
      continue;
    }

    for (const c of cuts) cutEdgeByTag.set(c.piece.tag, c.piece);
    const regions = curveFaceRegions(regionRings(gf.region), cuts.map(c => c.seg), baseTol)
      .filter(r => regionInteriorPoint(r) !== null && Math.abs(regionArea(r)) > baseTol * baseTol);

    if (regions.length < 2 && targets.length === 1) {
      throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_SELF_INTERSECT', 'projected closed profile fails to partition target face into interior and exterior regions.');
    }

    const subRegs: ClassifiedSubRegion[] = regions.map(r => ({
      tfIdx: tIdx,
      brepIdx: bIdx,
      region: r,
      key: to3(gf, regionInteriorPoint(r)!),
      kind: 'unknown',
    }));

    // Classify each region in 3D world space using the oriented cutPiece inward normal M_in = N_out x T,
    // which is completely invariant to UV parameterization handedness or face sense.
    const stepScale = Math.max(baseTol * 50, Math.min(1e-2, 1e-3 * scaleMM));

    for (const r of subRegs) {
      for (const ring of regionRings(r.region)) {
        for (const seg of ring) {
          if (!seg.tag || !seg.tag.startsWith('embcut:')) continue;
          const mid2 = segAt2(seg, 0.5);
          const a = segAt2(seg, 0.45), b = segAt2(seg, 0.55);
          const dx = b[0] - a[0], dy = b[1] - a[1];
          const dl = Math.hypot(dx, dy);
          if (!(dl > 1e-12)) continue;
          const cutPiece = cutEdgeByTag.get(seg.tag);
          if (!cutPiece) continue;

          // Step strictly into region `r` in 2D using CCW 2D ring left-hand rule
          const left2: XY = [-dy / dl, dx / dl];
          let insidePt2: XY | null = null;
          for (const mult of [1, 0.1, 0.01]) {
            const testPt: XY = [mid2[0] + left2[0] * stepScale * mult, mid2[1] + left2[1] * stepScale * mult];
            if (locateInRegion(testPt, r.region, baseTol * 0.1) === 'in') {
              insidePt2 = testPt;
              break;
            }
          }
          if (!insidePt2) continue;

          const pSegMid3 = to3(gf, mid2);
          const insidePt3 = to3(gf, insidePt2);
          const vec3 = sub(insidePt3, pSegMid3);
          // Match parameter along cutPiece nearest pSegMid3
          let bestU = 0.5, bestD2 = point3DistSq(pSegMid3, cutPiece.baseAt(0.5));
          for (const u of [0.1, 0.25, 0.4, 0.5, 0.6, 0.75, 0.9]) {
            const d2 = point3DistSq(pSegMid3, cutPiece.baseAt(u));
            if (d2 < bestD2) { bestD2 = d2; bestU = u; }
          }
          const uLoT = Math.max(0, bestU - 0.04), uHiT = Math.min(1, bestU + 0.04);
          const tang3 = sub(cutPiece.baseAt(uHiT), cutPiece.baseAt(uLoT));
          if (!(len(tang3) > 1e-12) || !(len(vec3) > 1e-12)) continue;
          const mIn3 = cross(cutPiece.normalAt(bestU), tang3);
          const label: 'interior' | 'exterior' = dot(vec3, mIn3) >= 0 ? 'interior' : 'exterior';
          if (r.kind !== 'unknown' && r.kind !== label) {
            const tags = regionRings(r.region).flat().map(x => x.tag ?? 'edge').join(',');
            throw new SurfaceEmbossError(
              'GEOMETRY',
              'SURFACE_EMBOSS_SELF_INTERSECT',
              `profile cut edges produce inconsistent inside/outside orientation on surface (face=${targets[tIdx].name}, seg=${seg.tag}, existing=${r.kind}, new=${label}, dot=${dot(vec3, mIn3).toExponential(2)}, tags=[${tags}], cutsOnFace=${cuts.map(c => c.piece.tag).join(',')}).`,
            );
          }
          r.kind = label;
        }
      }
    }

    // Flood unknown islands on this same face using shared edge midpoints
    let changed = true;
    while (changed) {
      changed = false;
      for (const r of subRegs) {
        if (r.kind !== 'unknown') continue;
        // An uncut island inside a single face not touching a cut directly must touch outer boundary -> exterior
        // unless separated ONLY by a non-cut seam edge handled globally below.
        const pin2 = regionInteriorPoint(r.region);
        if (!pin2) continue;
        // Single-face fallback: count crossings or check other classified siblings sharing non-cut edges
        for (const other of subRegs) {
          if (other.kind === 'unknown') continue;
          const rMids = new Set(regionRings(r.region).flat().map(s => segAt2(s, 0.5).map(v => Math.round(v / (baseTol * 5))).join(',')));
          const sharesNonCut = regionRings(other.region).flat().some(s => {
            if (s.tag?.startsWith('embcut:')) return false;
            const k = segAt2(s, 0.5).map(v => Math.round(v / (baseTol * 5))).join(',');
            return rMids.has(k);
          });
          if (sharesNonCut) { r.kind = other.kind; changed = true; break; }
        }
      }
    }
    allTargetSubRegions.push(...subRegs);
  }

  // Global cross-face seam propagation for multi-face regions (e.g., whole interior patch between split neighbors)
  // using a 27-neighbor spatial welder so seam midpoints straddling quantization boundaries never miss.
  const seamSnap = Math.max(baseTol * 20, traceTol * 0.2);
  const seamMidWelder = new SpatialVertexIndex27(seamSnap);
  const subMidIds = new Map<ClassifiedSubRegion, number[]>();
  for (const sub of allTargetSubRegions) {
    const gf = allBaseFaces[sub.brepIdx];
    const ids: number[] = [];
    for (const ring of regionRings(sub.region)) {
      for (const seg of ring) {
        if (seg.tag?.startsWith('embcut:')) continue;
        ids.push(seamMidWelder.getOrInsertPoint(to3(gf, segAt2(seg, 0.5))));
      }
    }
    subMidIds.set(sub, ids);
  }
  let globalChanged = true;
  while (globalChanged) {
    globalChanged = false;
    const labeledEdges = new Map<number, 'interior' | 'exterior'>();
    for (const sub of allTargetSubRegions) {
      if (sub.kind === 'unknown') continue;
      for (const id of subMidIds.get(sub) ?? []) labeledEdges.set(id, sub.kind);
    }
    for (const sub of allTargetSubRegions) {
      if (sub.kind !== 'unknown') continue;
      for (const id of subMidIds.get(sub) ?? []) {
        const hit = labeledEdges.get(id);
        if (hit) { sub.kind = hit; globalChanged = true; break; }
      }
    }
  }
  for (const sub of allTargetSubRegions) {
    if (sub.kind === 'unknown') sub.kind = 'exterior';
  }

  const interiorSubs = allTargetSubRegions.filter(s => s.kind === 'interior');
  const exteriorSubs = allTargetSubRegions.filter(s => s.kind === 'exterior');
  if (!interiorSubs.length) {
    throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_MISS', 'profile encloses zero valid area on the target faces.');
  }

  // Build final Piece list + names + frozen untouched faces
  const untouchedPieces: Piece[] = [];
  const untouchedNames: string[] = [];
  const frozen = new Map<Piece, FrozenFace>();

  for (let i = 0; i < brep.faces.length; i++) {
    if (targetFaceIndexSet.has(i)) continue;
    const gf = allBaseFaces[i];
    const pin = regionInteriorPoint(gf.region);
    const p: Piece = { face: gf, region: gf.region, out: 1, key: pin ? to3(gf, pin) : [0, 0, 0] };
    untouchedPieces.push(p);
    untouchedNames.push(brep.faces[i].name ?? brep.faces[i].id);
    frozen.set(p, { face: brep.faces[i], brep });
  }

  const takenNames = new Set(untouchedNames);
  const allocUniqueName = (preferred: string): string => {
    if (!takenNames.has(preferred)) { takenNames.add(preferred); return preferred; }
    let idx = 1;
    while (takenNames.has(`${preferred}_r${idx}`)) idx++;
    const name = `${preferred}_r${idx}`;
    takenNames.add(name);
    return name;
  };

  const resultPieces: Piece[] = [...untouchedPieces];
  const resultNames: string[] = [...untouchedNames];
  const embossedFaceNames: string[] = [];
  const wallFaceNames: string[] = [];

  if (mode === 'split-face') {
    for (let i = 0; i < exteriorSubs.length; i++) {
      const sub = exteriorSubs[i];
      const gf = allBaseFaces[sub.brepIdx];
      resultPieces.push({ face: gf, region: sub.region, out: 1, key: sub.key });
      resultNames.push(allocUniqueName(brep.faces[sub.brepIdx].name ?? brep.faces[sub.brepIdx].id));
    }
    for (let i = 0; i < interiorSubs.length; i++) {
      const sub = interiorSubs[i];
      const gf = allBaseFaces[sub.brepIdx];
      resultPieces.push({ face: gf, region: sub.region, out: 1, key: sub.key });
      const nm = allocUniqueName(`${opId}.split${i}`);
      resultNames.push(nm);
      embossedFaceNames.push(nm);
    }

    const stitched = attachOperationLineage(
      stitch(resultPieces, opId, tols, true, maxInputTolerance(brep), resultNames, edgeFitTol, frozen),
      [brep], opId, 'surface-emboss',
    );
    const chk = checkBrep(stitched, { strict: true });
    if (!chk.valid) {
      throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_SELF_INTERSECT', chk.issues[0] ?? 'split-face B-rep check failed.');
    }
    return {
      brep: stitched,
      report: {
        mode,
        projection,
        depth: 0,
        targetFaces: targets.map(t => t.name),
        embossedFaces: embossedFaceNames,
        wallFaces: [],
        minCurvatureClearanceRatio: 1,
        ...(tangentChainExpanded ? { tangentChainExpanded: true } : {}),
        ...(inferredTargetFace ? { inferredTargetFace: true } : {}),
      },
    };
  }

  // Emboss / Deboss: curvature/clearance check, adaptive freeform cell subdivision, ruled walls, and offset cap patches
  const cellTargetTol = Math.max(baseTol * 5, 5e-7 * scaleMM);
  const refinedInteriorSubs: ClassifiedSubRegion[] = [];
  for (let i = 0; i < interiorSubs.length; i++) {
    const sub = interiorSubs[i];
    const tf = targets[sub.tfIdx];
    const gf = allBaseFaces[sub.brepIdx];
    refinedInteriorSubs.push(
      ...subdivideInteriorCell(
        { ...sub, kind: 'interior' as const },
        tf, gf, signedDepth, cellTargetTol, baseTol, opId, `c${i}`,
      ),
    );
  }

  let minCurvatureRatio = 1;
  const allOffsetEdgeCurves: Curve[] = [];
  const wallBaseCurvesByTag = new Map<string, Curve[]>();
  const interiorEdgeSnapTol = Math.max(baseTol * 20, traceTol * 0.25);
  const alignedInteriorSubs = splitInteriorTJunctions(refinedInteriorSubs, allBaseFaces, interiorEdgeSnapTol);
  const interiorKeyWelder = new SpatialVertexIndex27(interiorEdgeSnapTol);
  const key3Of = (p: Point): number => interiorKeyWelder.getOrInsertPoint(p);

  const interiorEdgeCounts = new Map<number, number>();
  for (const sub of alignedInteriorSubs) {
    const gf = allBaseFaces[sub.brepIdx];
    for (const ring of regionRings(sub.region)) {
      for (const seg of ring) {
        if (seg.tag?.startsWith('embcut:')) continue;
        const mid = to3(gf, segAt2(seg, 0.5));
        const k = key3Of(mid);
        interiorEdgeCounts.set(k, (interiorEdgeCounts.get(k) ?? 0) + 1);
      }
    }
  }

  const unorderedSeamKey = (gf: GFace, seg: CurveSegment2) => {
    const k0 = key3Of(to3(gf, segAt2(seg, 0)));
    const k1 = key3Of(to3(gf, segAt2(seg, 1)));
    const km = key3Of(to3(gf, segAt2(seg, 0.5)));
    return k0 <= k1 ? `${k0}|${k1}|${km}` : `${k1}|${k0}|${km}`;
  };
  const seamFitCache = new Map<string, { readonly startPt: Point; readonly pieces: readonly FittedEdgeSegmentSplit[] }>();

  for (let i = 0; i < alignedInteriorSubs.length; i++) {
    const item = alignedInteriorSubs[i];
    const tf = targets[item.tfIdx];
    const gf = allBaseFaces[item.brepIdx];

    const ratio = checkOffsetCurvatureAndClearance(
      tf, gf, item.region, gf.surf, signedDepth, allSolidTargets, targetFaceIdSet, brep.vertices, targetVertexIdSet, scaleMM, baseTol,
    );
    minCurvatureRatio = Math.min(minCurvatureRatio, ratio);

    const { offsetSurf, offsetAnalytic, mapUV2ToOffset2d } = buildAnalyticOrFittedOffsetSurf(
      tf, gf, signedDepth, item.region, edgeFitTol, `${opId}_offSurf_${i}`,
    );

    const segSplitMap = new Map<CurveSegment2, readonly FittedEdgeSegmentSplit[]>();
    const rings = regionRings(item.region);
    for (let rIdx = 0; rIdx < rings.length; rIdx++) {
      const ring = rings[rIdx];
      for (let sIdx = 0; sIdx < ring.length; sIdx++) {
        const seg = ring[sIdx];
        const tag = seg.tag ?? '';
        const isCut = tag.startsWith('embcut:');
        const pStart3 = to3(gf, segAt2(seg, 0));
        const pEnd3 = to3(gf, segAt2(seg, 1));
        if (dist(pStart3, pEnd3) <= baseTol && dist(pStart3, to3(gf, segAt2(seg, 0.5))) <= baseTol) {
          continue; // Collapsed NURBS pole edge has zero 3D length
        }

        const evalPairAt = (u: number) => {
          const xy = segAt2(seg, u);
          const p = to3(gf, xy);
          let nVec: Point;
          if (gf.surf.kind === 'plane') {
            nVec = gf.surf.n;
          } else if (gf.surf.kind === 'cylinder') {
            const rel = sub(p, gf.surf.c);
            nVec = scale(unit(sub(rel, scale(gf.surf.a, dot(rel, gf.surf.a)))), gf.surf.s);
          } else {
            const ns = gf.surf as Extract<Surf, { kind: 'nurbs' }>;
            nVec = safeSurfaceNormalOutward(tf, xy[0] / ns.ku, xy[1] / ns.kv);
          }
          return { p, pOff: add(p, scale(nVec, signedDepth)) };
        };

        if (!isCut) {
          const mid = to3(gf, segAt2(seg, 0.5));
          const sharedCount = interiorEdgeCounts.get(key3Of(mid)) ?? 0;
          if (sharedCount >= 2) {
            // Shared seam between adjacent interior cap cells/faces: share identical fitted curves on both sides
            const sKey = unorderedSeamKey(gf, seg);
            const cached = seamFitCache.get(sKey);
            if (cached) {
              const reversed = dist(cached.startPt, pStart3) > dist(cached.startPt, pEnd3);
              const matched: FittedEdgeSegmentSplit[] = reversed
                ? [...cached.pieces].reverse().map(sp => ({
                    tStart: 1 - sp.tEnd,
                    tEnd: 1 - sp.tStart,
                    offCurve: curveReversed(sp.offCurve),
                  }))
                : [...cached.pieces];
              segSplitMap.set(seg, matched);
            } else {
              const seamFits = fitPairedCubicPieces((u) => {
                const pr = evalPairAt(u);
                return { p: pr.pOff!, pOff: null };
              }, 0, 1, edgeFitTol, `${opId}_sm${i}_${rIdx}_${sIdx}`);
              const mapped: FittedEdgeSegmentSplit[] = seamFits.map(f => ({
                tStart: f.tStart,
                tEnd: f.tEnd,
                offCurve: f.baseCurve,
              }));
              seamFitCache.set(sKey, { startPt: pStart3, pieces: mapped });
              segSplitMap.set(seg, mapped);
            }
            continue;
          }
        }

        const subFits = fitPairedCubicPieces(evalPairAt, 0, 1, edgeFitTol, `${opId}_w${i}_${rIdx}_${sIdx}`);
        const splitRecords: FittedEdgeSegmentSplit[] = [];
        for (let wi = 0; wi < subFits.length; wi++) {
          const wf = subFits[wi];
          const wName = allocUniqueName(`${opId}.wall${wallFaceNames.length}`);
          const wSurfId = `${opId}_wall${wallFaceNames.length}`.replace(/[^A-Za-z0-9_-]/g, '_');
          const wallPiece = buildRuledWallPiece(wf.baseCurve, wf.offCurve!, wName, wSurfId, baseTol);
          resultPieces.push(wallPiece);
          resultNames.push(wName);
          wallFaceNames.push(wName);
          if (wf.offCurve) allOffsetEdgeCurves.push(wf.offCurve);
          splitRecords.push({ tStart: wf.tStart, tEnd: wf.tEnd, offCurve: wf.offCurve! });
          if (isCut) {
            const list = wallBaseCurvesByTag.get(tag) ?? [];
            list.push(wf.baseCurve);
            wallBaseCurvesByTag.set(tag, list);
          }
        }
        segSplitMap.set(seg, splitRecords);
      }
    }

    const liftedRegion = liftRegionToOffsetFace(
      item.region, gf, { ...gf, surf: offsetSurf } as GFace,
      mapUV2ToOffset2d, segSplitMap, signedDepth, tf, edgeFitTol, opId, `cap${i}`,
    );

    const capKey2 = regionInteriorPoint(liftedRegion);
    const dummyOffFace: GFace = {
      solid: 0,
      surf: offsetSurf,
      region: liftedRegion,
      out: 1,
      min: [gf.min[0] - Math.abs(depth), gf.min[1] - Math.abs(depth), gf.min[2] - Math.abs(depth)],
      max: [gf.max[0] + Math.abs(depth), gf.max[1] + Math.abs(depth), gf.max[2] + Math.abs(depth)],
      cuts: [],
      id: `${opId}_cap${i}`,
      ...(offsetAnalytic ? { analytic: offsetAnalytic } : {}),
    };
    const capKey3 = capKey2 ? to3(dummyOffFace, capKey2) : add(item.key, scale([0, 0, 1], signedDepth));
    resultPieces.push({ face: dummyOffFace, region: liftedRegion, out: 1, key: capKey3 });
    const capName = allocUniqueName(`${opId}.${mode}${i}`);
    resultNames.push(capName);
    embossedFaceNames.push(capName);
  }

  // Push exterior regions AFTER syncing cut edges to exact matching wall base curves
  const closestParamOnSeg = (gf: GFace, seg: CurveSegment2, pt: Point): number => {
    let bestT = 0.5, bestD2 = Infinity;
    for (let k = 0; k <= 32; k++) {
      const t = k / 32;
      const d2 = point3DistSq(to3(gf, segAt2(seg, t)), pt);
      if (d2 < bestD2) { bestD2 = d2; bestT = t; }
    }
    return bestT;
  };
  for (let i = 0; i < exteriorSubs.length; i++) {
    const ext = exteriorSubs[i];
    const gf = allBaseFaces[ext.brepIdx];
    const syncSeg = (seg: CurveSegment2): CurveSegment2[] => {
      const tag = seg.tag ?? '';
      const wallCurves = tag ? wallBaseCurvesByTag.get(tag) : undefined;
      if (!wallCurves || !wallCurves.length) return [seg];
      const segS0 = to3(gf, segAt2(seg, 0)), segS1 = to3(gf, segAt2(seg, 1));
      const matched: { param: number; curve: Curve }[] = [];
      for (const wc of wallCurves) {
        const [d0, d1] = curveDomain(wc);
        const wMid = evaluateCurve(wc, 0.5 * (d0 + d1));
        const tMid = closestParamOnSeg(gf, seg, wMid);
        if (dist(wMid, to3(gf, segAt2(seg, tMid))) > Math.max(traceTol, 0.05)) continue;
        const w0 = evaluateCurve(wc, d0), w1 = evaluateCurve(wc, d1);
        const forward = dot(sub(w1, w0), sub(segS1, segS0)) >= 0;
        matched.push({ param: tMid, curve: forward ? wc : curveReversed(wc) });
      }
      if (!matched.length) return [seg];
      matched.sort((a, b) => a.param - b.param);
      return matched.map((m) => {
        const evC = curveEvaluator(m.curve);
        const [d0, d1] = curveDomain(m.curve);
        return {
          kind: 'curve',
          f: (t: number) => to2(gf, evC(t)),
          t0: d0, t1: d1,
          tag,
          src: evC,
          srcCurve: m.curve,
        } as CurveSegment2;
      });
    };
    const syncedRegion: CurveRegion2 = {
      outer: ext.region.outer.flatMap(syncSeg),
      holes: ext.region.holes.map(h => h.flatMap(syncSeg)),
    };
    resultPieces.push({ face: gf, region: syncedRegion, out: 1, key: ext.key });
    resultNames.push(allocUniqueName(brep.faces[ext.brepIdx].name ?? brep.faces[ext.brepIdx].id));
  }

  checkOffsetBoundarySelfIntersection(allOffsetEdgeCurves, Math.max(1e-5, edgeFitTol * 20));

  const outBrep = attachOperationLineage(
    stitch(resultPieces, opId, tols, true, maxInputTolerance(brep), resultNames, edgeFitTol, frozen),
    [brep], opId, 'surface-emboss',
  );
  const check = checkBrep(outBrep, { strict: true });
  if (!check.valid) {
    throw new SurfaceEmbossError(
      'GEOMETRY',
      'SURFACE_EMBOSS_SELF_INTERSECT',
      check.issues[0] ?? 'stitched emboss/deboss solid failed strict B-rep validation.',
    );
  }
  checkEmbossMeshSelfIntersection(outBrep, new Set([...embossedFaceNames, ...wallFaceNames]), scaleMM);

  return {
    brep: outBrep,
    report: {
      mode,
      projection,
      depth,
      targetFaces: targets.map(t => t.name),
      embossedFaces: embossedFaceNames,
      wallFaces: wallFaceNames,
      minCurvatureClearanceRatio: minCurvatureRatio,
      ...(tangentChainExpanded ? { tangentChainExpanded: true } : {}),
      ...(inferredTargetFace ? { inferredTargetFace: true } : {}),
    },
  };
}
