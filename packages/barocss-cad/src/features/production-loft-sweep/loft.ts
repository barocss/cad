/**
 * Production Loft & Sweep Controls (#3492) — Pillars 1, 2 & 3 Public API: `productionLoftSolid`.
 */
import { BrepError, checkBrep, type Brep } from '../../brep/brep-core.js';
import { attachOperationLineage } from '../../brep/brep-lineage.js';
import {
  assertNoCrossingGuideRails,
  assertNoSelfIntersectingRailPoints,
} from '../../brep/rail-validation-internal.js';
import { brepMassProperties } from '../../brep/solid-mass.js';
import { curveDomain, evaluateCurve, validateCurve } from '../../core/math.js';
import { add, addScaled, clamp, dist, dot, dotSub, len, scale, sub, subScaled } from '../../core/vec3.js';
import type { Point, XY } from '../../types.js';
import type {
  HermiteSampleRing,
  LoftSelfIntersectionDiagnostic,
  ProductionLoftOptions,
  ProductionLoftResult,
  ResolvedProfileSection,
  RmfFrame,
  TwistAndSelfIntersectionReport,
} from './types.js';
import { buildResolvedProfileSection, prodLoftSafeId } from './profile-sampling.js';
import { buildSectionSynchronization, checkRingLoopSelfIntersection } from './twist-sync.js';
import {
  buildWatertightLoftBrepFromRings,
  computeEndBoundaryDerivatives,
  computeRmfFramesAlongCurve,
  evalCubicHermite,
  evalQuinticHermite,
} from './continuity-rmf.js';

export function productionLoftSolid(options: ProductionLoftOptions): ProductionLoftResult {
  if (!Array.isArray(options.sections) || options.sections.length < 2) {
    throw new BrepError('INPUT', '[INVALID_INPUT] productionLoftSolid requires at least 2 sections.');
  }
  const opId = prodLoftSafeId(options.id ?? options.name ?? 'production_loft');
  const rejectSI = options.rejectSelfIntersection ?? true;

  let apexStart: Point | null = null;
  let apexEnd: Point | null = null;
  const profileSections: ResolvedProfileSection[] = [];

  for (let i = 0; i < options.sections.length; i++) {
    const sec = options.sections[i];
    if (sec.kind === 'point') {
      if (sec.point.some((c: number) => !Number.isFinite(c))) {
        throw new BrepError('INPUT', `[INVALID_INPUT] Apex point at section ${i} must be finite.`);
      }
      if (i === 0) {
        apexStart = [sec.point[0], sec.point[1], sec.point[2]];
      } else if (i === options.sections.length - 1) {
        apexEnd = [sec.point[0], sec.point[1], sec.point[2]];
      } else {
        throw new BrepError('INPUT', `[INVALID_INPUT] Singular apex point sections are only supported at start or end (section ${i}).`);
      }
    } else {
      profileSections.push(buildResolvedProfileSection(sec, i));
    }
  }
  if (profileSections.length < 1) {
    throw new BrepError('INPUT', '[INVALID_INPUT] productionLoftSolid requires at least 1 closed profile section.');
  }

  const guides = options.guides ?? [];
  const sampledGuides: Point[][] = [];
  for (let g = 0; g < guides.length; g++) {
    const gc = guides[g];
    validateCurve(gc);
    const [gt0, gt1] = curveDomain(gc);
    const pts: Point[] = [];
    for (let k = 0; k <= 48; k++) {
      pts.push(evaluateCurve(gc, gt0 + ((gt1 - gt0) * k) / 48));
    }
    assertNoSelfIntersectingRailPoints(pts, `loft guide rail #${g + 1}`, false);
    sampledGuides.push(pts);
  }
  if (sampledGuides.length >= 2) {
    assertNoCrossingGuideRails(sampledGuides, 'loft guide rails');
  }

  const sampleCount = clamp(Math.round(options.profileSamples ?? 24), 8, 128);
  const sync = buildSectionSynchronization(profileSections, {
    sampleCount,
    syncPins: options.syncPins,
    minimizeTwist: options.minimizeTwist ?? true,
  });

  const controlRings: Point[][] = [];
  if (apexStart) {
    controlRings.push(Array.from({ length: sampleCount }, () => apexStart!));
  }
  for (const r of sync.synchronizedRings) {
    controlRings.push(r);
  }
  if (apexEnd) {
    controlRings.push(Array.from({ length: sampleCount }, () => apexEnd!));
  }

  const totalSec = controlRings.length;
  const spanCount = totalSec - 1;
  const stepsPerSpan = clamp(Math.round(options.spanSamples ?? 12), 4, 48);

  const startNormal = profileSections[0].frame.normal;
  const endNormal = profileSections[profileSections.length - 1].frame.normal;
  const startDerivs = computeEndBoundaryDerivatives(
    options.startCondition,
    controlRings[0],
    controlRings[1],
    startNormal,
    true,
  );
  const endDerivs = computeEndBoundaryDerivatives(
    options.endCondition,
    controlRings[totalSec - 1],
    controlRings[totalSec - 2],
    endNormal,
    false,
  );

  const usedCenterline = Boolean(options.centerline);
  let centerlineFrames: RmfFrame[] | null = null;
  if (options.centerline) {
    validateCurve(options.centerline);
    centerlineFrames = computeRmfFramesAlongCurve(
      options.centerline,
      spanCount * stepsPerSpan,
      profileSections[0].frame.xAxis,
    );
  }

  const tangentsBySec: Point[][] = [];
  for (let s = 0; s < totalSec; s++) {
    if (s === 0) {
      tangentsBySec.push([...startDerivs.tangents]);
    } else if (s === totalSec - 1) {
      tangentsBySec.push([...endDerivs.tangents]);
    } else {
      const row: Point[] = [];
      for (let i = 0; i < sampleCount; i++) {
        row.push(scale(sub(controlRings[s + 1][i], controlRings[s - 1][i]), 0.5));
      }
      tangentsBySec.push(row);
    }
  }

  const useQuinticStart = startDerivs.kind === 'curvature-to-face';
  const useQuinticEnd = endDerivs.kind === 'curvature-to-face';
  const totalStations = spanCount * stepsPerSpan;
  const allRings: HermiteSampleRing[] = [];

  for (let sp = 0; sp < spanCount; sp++) {
    const pA = controlRings[sp];
    const pB = controlRings[sp + 1];
    const tA = tangentsBySec[sp];
    const tB = tangentsBySec[sp + 1];
    const kStart = sp === 0 ? 0 : 1;
    for (let k = kStart; k <= stepsPerSpan; k++) {
      const localT = k / stepsPerSpan;
      const globalV = (sp * stepsPerSpan + k) / totalStations;
      const ringPts: Point[] = [];

      if (usedCenterline && centerlineFrames) {
        const frameIdx = sp * stepsPerSpan + k;
        const cf = centerlineFrames[frameIdx];
        const secA = profileSections[Math.min(sp, profileSections.length - 1)];
        const secB = profileSections[Math.min(sp + (apexStart ? 0 : 1), profileSections.length - 1)];
        const startIsApex = sp === 0 && apexStart !== null;
        const endIsApex = sp === spanCount - 1 && apexEnd !== null;
        for (let i = 0; i < sampleCount; i++) {
          const locA = startIsApex
            ? [0, 0] as XY
            : [dotSub(pA[i], secA.centroid3D, secA.frame.xAxis), dotSub(pA[i], secA.centroid3D, secA.frame.yAxis)] as XY;
          const locB = endIsApex
            ? [0, 0] as XY
            : [dotSub(pB[i], secB.centroid3D, secB.frame.xAxis), dotSub(pB[i], secB.centroid3D, secB.frame.yAxis)] as XY;
          const lx = (1 - localT) * locA[0] + localT * locB[0];
          const ly = (1 - localT) * locA[1] + localT * locB[1];
          ringPts.push(add(cf.point, addScaled(scale(cf.xAxis, lx), cf.yAxis, ly)));
        }
      } else {
        const doQuintic = (sp === 0 && useQuinticStart) || (sp === spanCount - 1 && useQuinticEnd);
        for (let i = 0; i < sampleCount; i++) {
          if (doQuintic) {
            const a0 = sp === 0 && useQuinticStart ? startDerivs.secondDerivs[i] : [0, 0, 0] as Point;
            const a1 = sp === spanCount - 1 && useQuinticEnd ? endDerivs.secondDerivs[i] : [0, 0, 0] as Point;
            ringPts.push(evalQuinticHermite(pA[i], pB[i], tA[i], tB[i], a0, a1, localT));
          } else {
            ringPts.push(evalCubicHermite(pA[i], pB[i], tA[i], tB[i], localT));
          }
        }
      }
      allRings.push({ points: ringPts, v: globalV });
    }
  }

  let maxGuideDeviationMM = 0;
  if (guides.length > 0) {
    const refRingIdx = apexStart ? 1 : 0;
    const refRing = allRings[refRingIdx].points;
    const guideAnchorIdx: number[] = [];
    for (const gc of guides) {
      const [gt0] = curveDomain(gc);
      const gp0 = evaluateCurve(gc, gt0);
      let bestI = 0;
      let bestD = Infinity;
      for (let i = 0; i < sampleCount; i++) {
        const d = dist(refRing[i], gp0);
        if (d < bestD) {
          bestD = d;
          bestI = i;
        }
      }
      guideAnchorIdx.push(bestI);
    }

    for (let rIdx = 0; rIdx < allRings.length; rIdx++) {
      const v = allRings[rIdx].v;
      if ((apexStart && rIdx === 0) || (apexEnd && rIdx === allRings.length - 1)) continue;
      const basePts = allRings[rIdx].points;
      const deltas: { readonly anchorIdx: number; readonly disp: Point }[] = [];
      for (let g = 0; g < guides.length; g++) {
        const gc = guides[g];
        const [gt0, gt1] = curveDomain(gc);
        const gp = evaluateCurve(gc, gt0 + (gt1 - gt0) * v);
        const aIdx = guideAnchorIdx[g];
        deltas.push({ anchorIdx: aIdx, disp: sub(gp, basePts[aIdx]) });
      }
      const adjusted: Point[] = [];
      for (let i = 0; i < sampleCount; i++) {
        if (deltas.length === 1) {
          adjusted.push(add(basePts[i], deltas[0].disp));
          continue;
        }
        let wSum = 0;
        let dx = 0;
        let dy = 0;
        let dz = 0;
        let exactHit = -1;
        for (let g = 0; g < deltas.length; g++) {
          const rawStep = Math.abs(i - deltas[g].anchorIdx);
          const cycDist = Math.min(rawStep, sampleCount - rawStep);
          if (cycDist === 0) {
            exactHit = g;
            break;
          }
          const w = 1 / (cycDist * cycDist);
          wSum += w;
          dx += w * deltas[g].disp[0];
          dy += w * deltas[g].disp[1];
          dz += w * deltas[g].disp[2];
        }
        if (exactHit >= 0) {
          adjusted.push(add(basePts[i], deltas[exactHit].disp));
        } else {
          adjusted.push(add(basePts[i], [dx / wSum, dy / wSum, dz / wSum]));
        }
      }
      allRings[rIdx] = { points: adjusted, v };
      for (let g = 0; g < guides.length; g++) {
        const gc = guides[g];
        const [gt0, gt1] = curveDomain(gc);
        const gp = evaluateCurve(gc, gt0 + (gt1 - gt0) * v);
        const err = dist(adjusted[guideAnchorIdx[g]], gp);
        if (err > maxGuideDeviationMM) maxGuideDeviationMM = err;
      }
    }
  }

  const extraDiagnostics: LoftSelfIntersectionDiagnostic[] = [...sync.report.selfIntersectionDiagnostics];
  const interiorRings: Point[][] = [];
  for (let rIdx = 0; rIdx < allRings.length; rIdx++) {
    if (apexStart && rIdx === 0) continue;
    if (apexEnd && rIdx === allRings.length - 1) continue;
    interiorRings.push([...allRings[rIdx].points]);
    if (rIdx > 0 && rIdx < allRings.length - 1 && rIdx % 2 === 0) {
      const diag = checkRingLoopSelfIntersection(allRings[rIdx].points, allRings[rIdx].v);
      if (diag) extraDiagnostics.push(diag);
    }
  }

  const finalSyncReport: TwistAndSelfIntersectionReport = {
    ...sync.report,
    hasSelfIntersection: extraDiagnostics.length > 0,
    selfIntersectionDiagnostics: extraDiagnostics,
  };
  if (rejectSI && finalSyncReport.hasSelfIntersection) {
    throw new BrepError(
      'GEOMETRY',
      `Production loft detected self-intersection: ${extraDiagnostics[0].detail}`,
    );
  }

  let maxStartG1ErrorDeg = 0;
  let maxEndG1ErrorDeg = 0;
  let maxStartG2Error = 0;
  let maxEndG2Error = 0;
  const dv = 1 / stepsPerSpan;

  if (!apexStart && allRings.length >= 3 && startDerivs.kind !== 'free') {
    for (let i = 0; i < sampleCount; i++) {
      const d1 = scale(sub(subScaled(scale(allRings[1].points[i], 4), allRings[0].points[i], 3), allRings[2].points[i]), 1 / (2 * dv));
      const l1 = len(d1);
      if (l1 > 1e-9) {
        const c = clamp(dot(scale(d1, 1 / l1), startDerivs.targetUnitDirs[i]), -1, 1);
        const ang = (Math.acos(c) * 180) / Math.PI;
        if (ang > maxStartG1ErrorDeg) maxStartG1ErrorDeg = ang;
      }
      if (startDerivs.kind === 'curvature-to-face') {
        const d2 = scale(
          add(subScaled(allRings[2].points[i], allRings[1].points[i], 2), allRings[0].points[i]),
          1 / (dv * dv),
        );
        const speed2 = Math.max(1e-9, dot(d1, d1));
        const curvActual = scale(d2, 1 / speed2);
        const err = dist(curvActual, startDerivs.targetCurvatures[i]);
        if (err > maxStartG2Error) maxStartG2Error = err;
      }
    }
  }
  if (!apexEnd && allRings.length >= 3 && endDerivs.kind !== 'free') {
    const last = allRings.length - 1;
    for (let i = 0; i < sampleCount; i++) {
      const d1 = scale(add(subScaled(scale(allRings[last].points[i], 3), allRings[last - 1].points[i], 4), allRings[last - 2].points[i]), 1 / (2 * dv));
      const l1 = len(d1);
      if (l1 > 1e-9) {
        const c = clamp(dot(scale(d1, 1 / l1), endDerivs.targetUnitDirs[i]), -1, 1);
        const ang = (Math.acos(c) * 180) / Math.PI;
        if (ang > maxEndG1ErrorDeg) maxEndG1ErrorDeg = ang;
      }
      if (endDerivs.kind === 'curvature-to-face') {
        const d2 = scale(
          add(subScaled(allRings[last].points[i], allRings[last - 1].points[i], 2), allRings[last - 2].points[i]),
          1 / (dv * dv),
        );
        const speed2 = Math.max(1e-9, dot(d1, d1));
        const curvActual = scale(d2, 1 / speed2);
        const err = dist(curvActual, endDerivs.targetCurvatures[i]);
        if (err > maxEndG2Error) maxEndG2Error = err;
      }
    }
  }

  const built = buildWatertightLoftBrepFromRings(opId, interiorRings, apexStart, apexEnd);
  const check = checkBrep(built, { strict: true });
  if (!check.valid) {
    throw new BrepError('GEOMETRY', `Production loft produced invalid B-rep: ${check.issues[0] ?? 'unknown issue'}`);
  }
  const sources: Brep[] = [];
  if (options.startCondition && ('brep' in options.startCondition)) sources.push(options.startCondition.brep);
  if (options.endCondition && ('brep' in options.endCondition)) sources.push(options.endCondition.brep);
  const finalBrep = sources.length > 0 ? attachOperationLineage(built, sources, opId, 'loft') : built;
  const volumeMM3 = brepMassProperties(finalBrep, 1).volume;

  return {
    brep: finalBrep,
    operation: 'production-loft',
    sectionCount: options.sections.length,
    hasApexStart: apexStart !== null,
    hasApexEnd: apexEnd !== null,
    startContinuity: startDerivs.kind,
    endContinuity: endDerivs.kind,
    startWeight: startDerivs.weight,
    endWeight: endDerivs.weight,
    maxStartG1ErrorDeg,
    maxEndG1ErrorDeg,
    maxStartG2Error,
    maxEndG2Error,
    guideRailCount: guides.length,
    maxGuideDeviationMM,
    usedCenterline,
    syncReport: finalSyncReport,
    volumeMM3,
    check,
  };
}
