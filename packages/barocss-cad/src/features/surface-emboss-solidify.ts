import { curveDomain, curveEvaluator, evaluateCurve, validateCurve } from '../core/math.js';
import { add, cross, dist, dot, len, scale, sub, unit, addScaled, subScaled, dotSub, clamp, unitCross } from '../core/vec3.js';
import { to2, type GFace } from '../brep/analytic-surface.js';
import { curve2, curve3 } from '../brep/analytic-boolean.js';
import type { Brep } from '../brep/brep-core.js';
import { tessellateBrep } from '../brep/brep-tessellate.js';
import { segAt as segAt2, type CurveSegment2, type XY } from '../brep/curved-arrangement.js';
import { triangleBvh } from '../mesh/triangle-bvh.js';
import { curveReversed } from '../nurbs/curves/curve-segment.js';
import type { Curve, Point } from '../types.js';
import type { EmbossWrapProfileRing2D, EmbossWrapSketchPlaneHint } from '../brep/emboss-wrap.js';
import { orthonormalBasis, projectPointOntoFaces, smoothSpansOf, type ProjectCurveMode, type SurfaceHit, type TargetFace } from './project-curve.js';
import { SurfaceEmbossError, type SurfaceEmbossRing, TRACE_SAMPLES, BISECTION_STEPS, CREASE_NORMAL_DOT, type PairedCutPiece, checkPolylineSelfIntersection, fitPairedCubicPieces, safeSurfaceNormalOutward } from './surface-emboss-projection.js';
import { signed2dClearance, rayMissDist, findSeamEdgePoint, buildFaceAdjacency, trianglesImproperlyIntersect } from './surface-emboss-trimming.js';

/** Verify no newly embossed cap or wall face improperly intersects any other face of the stitched solid. */
export function checkEmbossMeshSelfIntersection(
  brep: Brep,
  newFaceNames: ReadonlySet<string>,
  scaleMM: number,
): void {
  const newFaceIds = new Set<string>();
  for (const f of brep.faces) {
    if (f.name !== undefined && newFaceNames.has(f.name)) newFaceIds.add(f.id);
  }
  if (!newFaceIds.size) return;

  const adj = buildFaceAdjacency(brep);
  const mesh = tessellateBrep(brep);
  const nt = mesh.indices.length / 3;
  if (!nt) return;

  const triFaceIdx = new Int32Array(nt);
  const newTriIndices: number[] = [];
  for (let fi = 0; fi < mesh.faces.length; fi++) {
    const mf = mesh.faces[fi];
    const tStart = mf.indexOffset / 3;
    const tEnd = (mf.indexOffset + mf.indexCount) / 3;
    const isNew = newFaceIds.has(mf.faceId);
    for (let t = tStart; t < tEnd; t++) {
      triFaceIdx[t] = fi;
      if (isNew) newTriIndices.push(t);
    }
  }
  if (!newTriIndices.length) return;

  const bvh = triangleBvh(mesh.positions, mesh.indices);
  const P = bvh.positions, I = bvh.indices, B = bvh.box;
  const pad = Math.max(1e-7, 1e-7 * scaleMM);
  let stack = new Int32Array(256);

  for (let idx = 0; idx < newTriIndices.length; idx++) {
    const ta = newTriIndices[idx];
    const faIdx = triFaceIdx[ta];
    const faId = mesh.faces[faIdx].faceId;
    const adjA = adj.get(faId);

    const t3 = 3 * ta;
    const p0 = 3 * I[t3], p1 = 3 * I[t3 + 1], p2 = 3 * I[t3 + 2];
    const minX = Math.min(P[p0], P[p1], P[p2]) - pad;
    const minY = Math.min(P[p0 + 1], P[p1 + 1], P[p2 + 1]) - pad;
    const minZ = Math.min(P[p0 + 2], P[p1 + 2], P[p2 + 2]) - pad;
    const maxX = Math.max(P[p0], P[p1], P[p2]) + pad;
    const maxY = Math.max(P[p0 + 1], P[p1 + 1], P[p2 + 1]) + pad;
    const maxZ = Math.max(P[p0 + 2], P[p1 + 2], P[p2 + 2]) + pad;

    let top = 0;
    stack[top++] = 0;
    while (top > 0) {
      const node = stack[--top];
      const nb = 6 * node;
      if (B[nb] > maxX || B[nb + 3] < minX || B[nb + 1] > maxY || B[nb + 4] < minY || B[nb + 2] > maxZ || B[nb + 5] < minZ) {
        continue;
      }
      const left = bvh.left[node];
      if (left >= 0) {
        if (top + 2 > stack.length) {
          const grown = new Int32Array(stack.length * 2);
          grown.set(stack);
          stack = grown;
        }
        stack[top++] = left;
        stack[top++] = left + 1;
        continue;
      }
      for (let i = bvh.start[node], e = i + bvh.count[node]; i < e; i++) {
        const tb = bvh.order[i];
        if (tb === ta) continue;
        const fbIdx = triFaceIdx[tb];
        if (fbIdx === faIdx) continue;
        const fbId = mesh.faces[fbIdx].faceId;
        if (newFaceIds.has(fbId) && tb < ta) continue;
        const isAdj = adjA ? adjA.has(fbId) : false;
        if (trianglesImproperlyIntersect(P, I, ta, tb, isAdj, scaleMM)) {
          throw new SurfaceEmbossError(
            'GEOMETRY',
            'SURFACE_EMBOSS_SELF_INTERSECT',
            'emboss/deboss cap or wall surface intersects existing solid geometry.',
          );
        }
      }
    }
  }
}

/** Extract clean boundary UV curves and fit exact base + offset edge curves for a face cut. */
export function closeAndFilterEmbossSpans<T extends {
  readonly tfIndex: number;
  readonly tStart: number;
  readonly tEnd: number;
  readonly startPt: Point;
  readonly endPt: Point;
}>(
  spanRecords: T[],
  brep: Brep,
  targets: readonly TargetFace[],
  minSpanLen: number,
  gapLimit: number,
  closeLoop: boolean,
): T[] {
  if (closeLoop && spanRecords.length > 0) {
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
  const filteredSpans: T[] = [];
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
  return filteredSpans;
}

export function appendEmbossPerFaceCut(
  perFaceCuts: Map<number, { seg: CurveSegment2; inward: boolean; piece: PairedCutPiece }[]>,
  tfIndex: number,
  tf: TargetFace,
  gf: GFace,
  baseCurve: Curve,
  fitTol: number,
  tag: string,
): void {
  const seg = curve2(gf, curve3(baseCurve, true), fitTol, tag);
  const s0 = segAt2(seg, 0), s1 = segAt2(seg, 1);
  const list = perFaceCuts.get(tfIndex) ?? [];
  const baseAt = curveEvaluator(baseCurve);
  const normalAt = (u: number) => {
    const pt = baseAt(u);
    if (gf.surf.kind === 'plane') return gf.surf.n;
    if (gf.surf.kind === 'cylinder') {
      const rel = sub(pt, gf.surf.c);
      const rad = subScaled(rel, gf.surf.a, dot(rel, gf.surf.a));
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
      faceIndex: tfIndex,
      baseCurve,
      uvStart: s0,
      uvEnd: s1,
      uvFn: (u: number) => (seg.kind === 'curve' ? seg.f(seg.t0 + (seg.t1 - seg.t0) * u) : segAt2(seg, u)),
      baseAt,
      normalAt,
      tag,
    },
  });
  perFaceCuts.set(tfIndex, list);
}

export function projectAndFitRings(
  brep: Brep,
  rings: readonly SurfaceEmbossRing[],
  targets: readonly TargetFace[],
  projection: ProjectCurveMode,
  dir: Point | null,
  basisFrame: { readonly e1: Point; readonly e2: Point } | null,
  signedDepth: number,
  wantsOffset: boolean,
  opId: string,
  fitTol: number,
  traceTol: number,
  allBaseFaces: readonly GFace[],
  brepFaceIndexOfTarget: readonly number[],
): {
  perFaceCuts: Map<number, { seg: CurveSegment2; piece: PairedCutPiece; inward: boolean }[]>;
} {
  const gapLimit = Math.max(0.05, 50 * traceTol);
  const perFaceCuts = new Map<number, { seg: CurveSegment2; piece: PairedCutPiece; inward: boolean }[]>();
  const sampledPolylines: Point[][] = [];

  for (let ri = 0; ri < rings.length; ri++) {
    const ring = rings[ri];
    try {
      validateCurve(ring.curve);
    } catch (e) {
      throw new SurfaceEmbossError('INPUT', 'SURFACE_EMBOSS_INPUT', e instanceof Error ? e.message : String(e));
    }
    const smoothSpans = smoothSpansOf(ring.curve);
    if (!smoothSpans.length) {
      throw new SurfaceEmbossError('INPUT', 'SURFACE_EMBOSS_INPUT', 'profile ring has zero length.');
    }

    const ringPoly: Point[] = [];
    const ev = curveEvaluator(ring.curve);
    let ringPrevHit: SurfaceHit | null = null;
    let firstRingHit: SurfaceHit | null = null;
    const spanRecords: {
      tfIndex: number;
      tStart: number;
      tEnd: number;
      startPt: Point;
      endPt: Point;
      prevCos: number;
    }[] = [];

    for (let si = 0; si < smoothSpans.length; si++) {
      const sp = smoothSpans[si];
      const N = TRACE_SAMPLES;
      const ts = new Array<number>(N + 1);
      const hits = new Array<SurfaceHit | null>(N + 1);
      let prev: SurfaceHit | null = ringPrevHit;
      let anyHit = false;
      let anyMiss = false;

      for (let i = 0; i <= N; i++) {
        const t = i === N ? sp.t1 : sp.t0 + ((sp.t1 - sp.t0) * i) / N;
        ts[i] = t;
        const h = projectPointOntoFaces(targets, ev(t), projection, dir, basisFrame, prev);
        hits[i] = h;
        if (h) {
          anyHit = true;
          if (!firstRingHit) firstRingHit = h;
          if (projection === 'along-direction' && dir) {
            const c = dot(dir, h.normal);
            if (Math.abs(c) <= 1e-3) {
              throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_SILHOUETTE', 'projection ray becomes tangent (silhouette) to curved target face.');
            }
          }
          prev = h;
        } else {
          anyMiss = true;
          prev = null;
        }
      }

      if (!anyHit) {
        throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_MISS', 'profile misses all target faces.');
      }
      if (anyMiss) {
        throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_OFF_SURFACE', 'profile falls outside target face boundary.');
      }
      ringPrevHit = prev;

      // Split span cleanly at face transitions and check G1 continuity / horizon fold
      let runStartT = ts[0];
      let runStartHit = hits[0]!;
      let prevCos = projection === 'along-direction' && dir ? dot(dir, runStartHit.normal) : 1;

      for (let i = 0; i < N; i++) {
        const a = hits[i]!, b = hits[i + 1]!;
        if (projection === 'along-direction' && dir) {
          const curCos = dot(dir, b.normal);
          if (curCos * prevCos < 0) {
            throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_SILHOUETTE', 'projection flips across surface horizon/silhouette.');
          }
          prevCos = curCos;
        }

        if (a.faceIndex !== b.faceIndex) {
          let loT = ts[i], loH = a, hiT = ts[i + 1], hiH = b;
          const singleA = [targets[loH.faceIndex]] as const;
          const singleB = [targets[hiH.faceIndex]] as const;
          const gfA = allBaseFaces[brepFaceIndexOfTarget[loH.faceIndex]];
          const gfB = allBaseFaces[brepFaceIndexOfTarget[hiH.faceIndex]];
          for (let step = 0; step < BISECTION_STEPS; step++) {
            const midT = 0.5 * (loT + hiT);
            const qMid = ev(midT);
            const hA = projectPointOntoFaces(singleA, qMid, projection, dir, basisFrame, null);
            const hB = projectPointOntoFaces(singleB, qMid, projection, dir, basisFrame, null);
            let onA: boolean;
            if (hA && !hB) {
              onA = true;
            } else if (!hA && hB) {
              onA = false;
            } else if (hA && hB) {
              const sA = signed2dClearance(gfA.region, to2(gfA, hA.point)) - rayMissDist(qMid, hA.point, projection, dir);
              const sB = signed2dClearance(gfB.region, to2(gfB, hB.point)) - rayMissDist(qMid, hB.point, projection, dir);
              onA = sA >= sB;
            } else {
              const midH = projectPointOntoFaces(targets, qMid, projection, dir, basisFrame, loH);
              if (!midH) {
                throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_OFF_SURFACE', 'profile crosses off target faces at seam transition.');
              }
              onA = midH.faceIndex === loH.faceIndex;
            }
            if (onA && hA) { loT = midT; loH = hA; }
            else if (!onA && hB) { hiT = midT; hiH = hB; }
            else {
              const midH = projectPointOntoFaces(targets, qMid, projection, dir, basisFrame, loH);
              if (!midH) throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_OFF_SURFACE', 'profile crosses off target faces at seam transition.');
              if (midH.faceIndex === loH.faceIndex) { loT = midT; loH = midH; }
              else { hiT = midT; hiH = midH; }
            }
          }
          const jump = dist(loH.point, hiH.point);
          if (jump > gapLimit) {
            throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_OFF_SURFACE', 'profile crosses an open gap between target faces.');
          }
          const ndot = dot(loH.normal, hiH.normal);
          if (wantsOffset && ndot < CREASE_NORMAL_DOT) {
            throw new SurfaceEmbossError(
              'GEOMETRY',
              'SURFACE_EMBOSS_CREASE',
              'emboss/deboss cannot bridge a sharp crease between target faces; split into separate planar/tangent regions.',
            );
          }
          const avgPt: Point = [
            0.5 * (loH.point[0] + hiH.point[0]),
            0.5 * (loH.point[1] + hiH.point[1]),
            0.5 * (loH.point[2] + hiH.point[2]),
          ];
          const seamPt = findSeamEdgePoint(brep, targets[loH.faceIndex].face.id, targets[hiH.faceIndex].face.id, avgPt, gapLimit);
          const sharedPt = seamPt ?? avgPt;
          spanRecords.push({
            tfIndex: runStartHit.faceIndex,
            tStart: runStartT,
            tEnd: loT,
            startPt: runStartHit.point,
            endPt: sharedPt,
            prevCos,
          });
          runStartT = hiT;
          runStartHit = { ...hiH, point: sharedPt };
        }
      }
      spanRecords.push({
        tfIndex: runStartHit.faceIndex,
        tStart: runStartT,
        tEnd: ts[N],
        startPt: runStartHit.point,
        endPt: hits[N]!.point,
        prevCos,
      });
    }

    if (firstRingHit && ringPrevHit && dist(firstRingHit.point, ringPrevHit.point) > gapLimit) {
      throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_SELF_INTERSECT', 'projected closed profile does not close smoothly onto target surface.');
    }
    const [rDom0, rDom1] = curveDomain(ring.curve);
    const filteredSpans = closeAndFilterEmbossSpans(
      spanRecords,
      brep,
      targets,
      Math.max(1e-5, 1e-5 * (rDom1 - rDom0)),
      gapLimit,
      Boolean(firstRingHit && ringPrevHit),
    );

    // Now fit exact cubic pieces on each single-face span and orient inward left side
    for (let k = 0; k < filteredSpans.length; k++) {
      const rec = filteredSpans[k];
      const tf = targets[rec.tfIndex];
      const gf = allBaseFaces[brepFaceIndexOfTarget[rec.tfIndex]];
      const isNurbs = gf.surf.kind === 'nurbs';
      const singleFace = [tf] as const;

      const tLen = rec.tEnd - rec.tStart;
      const epsT = Math.min(1e-6, 1e-3 * tLen);
      const hRawStart = projectPointOntoFaces(singleFace, ev(rec.tStart), projection, dir, basisFrame, null)
        ?? projectPointOntoFaces(singleFace, ev(rec.tStart + epsT), projection, dir, basisFrame, null);
      const hRawEnd = projectPointOntoFaces(singleFace, ev(rec.tEnd), projection, dir, basisFrame, hRawStart)
        ?? projectPointOntoFaces(singleFace, ev(rec.tEnd - epsT), projection, dir, basisFrame, hRawStart);
      const deltaStart: Point = hRawStart ? sub(rec.startPt, hRawStart.point) : [0, 0, 0];
      const deltaEnd: Point = hRawEnd ? sub(rec.endPt, hRawEnd.point) : [0, 0, 0];

      const evalAt = (t: number): { readonly p: Point; readonly pOff: Point | null; readonly uv?: XY; readonly nrm: Point } => {
        const s = clamp((t - rec.tStart) / tLen, 0, 1);
        if (s <= 1e-12 && hRawStart) {
          const p = rec.startPt;
          return { p, pOff: wantsOffset ? addScaled(p, hRawStart.normal, signedDepth) : null, uv: isNurbs ? [hRawStart.uv[0], hRawStart.uv[1]] : undefined, nrm: hRawStart.normal };
        }
        if (s >= 1 - 1e-12 && hRawEnd) {
          const p = rec.endPt;
          return { p, pOff: wantsOffset ? addScaled(p, hRawEnd.normal, signedDepth) : null, uv: isNurbs ? [hRawEnd.uv[0], hRawEnd.uv[1]] : undefined, nrm: hRawEnd.normal };
        }
        const h = projectPointOntoFaces(singleFace, ev(t), projection, dir, basisFrame, hRawStart);
        let p: Point;
        let nrm: Point;
        let uvVal: readonly [number, number] | undefined;
        if (h) {
          const blend: Point = [
            deltaStart[0] * (1 - s) + deltaEnd[0] * s,
            deltaStart[1] * (1 - s) + deltaEnd[1] * s,
            deltaStart[2] * (1 - s) + deltaEnd[2] * s,
          ];
          p = add(h.point, blend);
          nrm = h.normal;
          uvVal = h.uv;
        } else if (s < 0.1 && hRawStart) {
          p = rec.startPt;
          nrm = hRawStart.normal;
          uvVal = hRawStart.uv;
        } else if (s > 0.9 && hRawEnd) {
          p = rec.endPt;
          nrm = hRawEnd.normal;
          uvVal = hRawEnd.uv;
        } else {
          throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_OFF_SURFACE', 'curve point leaves target face during high-precision fitting.');
        }
        const pOff = wantsOffset ? addScaled(p, nrm, signedDepth) : null;
        return { p, pOff, uv: isNurbs && uvVal ? [uvVal[0], uvVal[1]] : undefined, nrm };
      };

      const pieces = fitPairedCubicPieces(
        (t) => evalAt(t),
        rec.tStart,
        rec.tEnd,
        fitTol,
        `${opId}_r${ri}_k${k}`,
        false,
      );

      for (let pi = 0; pi < pieces.length; pi++) {
        const piece = pieces[pi];
        const forwardCurve = piece.baseCurve;
        let baseCurve = forwardCurve;
        // Skip tiny degenerate sliver segments
        if (dist(evaluateCurve(baseCurve, 0), evaluateCurve(baseCurve, 1)) <= traceTol &&
            dist(evaluateCurve(baseCurve, 0), evaluateCurve(baseCurve, 0.5)) <= traceTol) {
          continue;
        }
        // Sample contiguous forward polyline for ring self-intersection check
        const fwdEv = curveEvaluator(forwardCurve);
        for (let s = 0; s < 12; s++) ringPoly.push(fwdEv(s / 12));
        if (k === spanRecords.length - 1 && pi === pieces.length - 1) ringPoly.push(fwdEv(1));

        // Check 3D orientation relative to sketch inwardSample so material is always on the LEFT of forward curve
        const tMid = 0.5 * (piece.tStart + piece.tEnd);
        const hMid = projectPointOntoFaces(singleFace, ev(tMid), projection, dir, basisFrame, null);
        const hIn = projectPointOntoFaces(targets, ring.inwardPointAt(tMid), projection, dir, basisFrame, hMid);
        let flipOrientation = false;
        if (hMid && hIn) {
          const p0 = evaluateCurve(baseCurve, 0.45);
          const p1 = evaluateCurve(baseCurve, 0.55);
          const tang = sub(p1, p0);
          if (len(tang) > 1e-12) {
            const leftDir = cross(hMid.normal, unit(tang));
            if (dotSub(hIn.point, hMid.point, leftDir) < 0) flipOrientation = true;
          }
        }
        if (flipOrientation) {
          baseCurve = curveReversed(baseCurve);
        }

        appendEmbossPerFaceCut(perFaceCuts, rec.tfIndex, tf, gf, baseCurve, fitTol, `embcut:${ri}:${k}:${pi}`);
      }
    }
    if (ringPoly.length >= 4) sampledPolylines.push(ringPoly);
  }

  if (checkPolylineSelfIntersection(sampledPolylines, Math.max(1e-5, fitTol * 10))) {
    throw new SurfaceEmbossError('GEOMETRY', 'SURFACE_EMBOSS_SELF_INTERSECT', 'projected profile crosses or pinches itself on target surface.');
  }

  return { perFaceCuts };
}

export function buildRing2DAdapter(
  ring: SurfaceEmbossRing,
  ringIndex: number,
  sketchPlane?: EmbossWrapSketchPlaneHint,
): EmbossWrapProfileRing2D {
  const id = ring.id ?? ring.curve.id ?? `profile_${ringIndex}`;
  if (ring.evaluate2D && ring.domain2D) {
    return {
      id,
      role: ring.role,
      domain: ring.domain2D,
      evaluate2D: ring.evaluate2D,
      ...(ring.inwardPointAt2D ? { inwardPointAt2D: ring.inwardPointAt2D } : {}),
    };
  }
  const ev = curveEvaluator(ring.curve);
  const dom = curveDomain(ring.curve);
  const origin: Point = sketchPlane ? [...sketchPlane.origin] : [0, 0, 0];
  const nRaw = sketchPlane ? unit(sketchPlane.normal) : ([0, 0, 1] as Point);
  let xAx: Point;
  if (sketchPlane?.xAxis && len(sketchPlane.xAxis) > 1e-9) {
    const proj = subScaled(sketchPlane.xAxis, nRaw, dot(sketchPlane.xAxis, nRaw));
    xAx = len(proj) > 1e-9 ? unit(proj) : orthonormalBasis(nRaw).e1;
  } else {
    xAx = Math.abs(nRaw[2]) > 0.99 ? [1, 0, 0] : orthonormalBasis(nRaw).e1;
  }
  const yAx = unitCross(nRaw, xAx);
  const proj2 = (p: Point): XY => {
    const rel = sub(p, origin);
    return [dot(rel, xAx), dot(rel, yAx)];
  };
  return {
    id,
    role: ring.role,
    domain: dom,
    evaluate2D: (t: number) => proj2(ev(t)),
    inwardPointAt2D: (t: number) => proj2(ring.inwardPointAt(t)),
  };
}
