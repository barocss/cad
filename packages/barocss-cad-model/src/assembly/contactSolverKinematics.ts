import { evaluateSurface, type Brep } from '@barocss/cad';
import { booleanAnalytic, brepEnclosingBounds, brepMassProperties, transformBrep } from '@barocss/cad/brep';
import { add, cross, dot, len, scale, sub, type Vec3 } from '../engine/vec3';
import type { ContactSetPair } from '../doc/types';
import type { SolvedBodyPose } from './mechanismSolver';
import {
  type ContactPose,
  type ContactPairEvaluation,
  toWorldPoint,
  toWorldDir,
  toLocalPoint,
  toLocalDir,
  safeUnit,
  clamp,
  angleWithinSpan,
  worldAabbGapBound,
  type PreparedPlaneFace,
  type PreparedCylinderFace,
  type NurbsSeedSample,
  type PreparedNurbsFace,
  type PreparedContactBody,
  evaluateNurbsPointAndNormal,
  evaluateNurbsFastWithPv,
} from './contactSolverGeometry';
import {
  pointInFaceLoops2D,
  closestPointsSegments3D,
  closestPointOnSegment3D,
  closestPointOnWorldPlaneFace,
  isPointStrictlyInsidePreparedBody,
  type RawContactCandidate,
  evalCylinderVsCylinder,
} from './contactSolverPairs';

function evalExternalCylinderVsPlane(
  cyl: PreparedCylinderFace,
  cylPose: ContactPose,
  cylBody: PreparedContactBody,
  plane: PreparedPlaneFace,
  planePose: ContactPose,
  cylIsA: boolean,
  planeBody: PreparedContactBody,
  upperCutoffMm = Infinity,
): RawContactCandidate | null {
  if (cyl.outward < 0) return null;

  const p0 = toWorldPoint(cylPose, add(cyl.center, scale(cyl.axis, cyl.vMin)));
  const p1 = toWorldPoint(cylPose, add(cyl.center, scale(cyl.axis, cyl.vMax)));
  const axisW = safeUnit(toWorldDir(cylPose, cyl.axis));
  const cCylW = toWorldPoint(cylPose, cyl.center);
  const e1CylW = safeUnit(toWorldDir(cylPose, cyl.e1));
  const e2CylW = safeUnit(toWorldDir(cylPose, cyl.e2));
  const oW = toWorldPoint(planePose, plane.origin);
  const nW = safeUnit(toWorldDir(planePose, plane.normal));
  const e1W = safeUnit(toWorldDir(planePose, plane.e1));
  const e2W = safeUnit(toWorldDir(planePose, plane.e2));

  const dirWithinCylArc = (worldDirFromAxis: Vec3): boolean => {
    if (cyl.fullCircle) return true;
    const rad = sub(worldDirFromAxis, scale(axisW, dot(worldDirFromAxis, axisW)));
    if (len(rad) <= 1e-9) return false;
    const th = Math.atan2(dot(rad, e2CylW), dot(rad, e1CylW));
    return angleWithinSpan(th, cyl.thetaMin, cyl.thetaMax, 1e-5);
  };

  const d0 = dot(sub(p0, oW), nW);
  const d1 = dot(sub(p1, oW), nW);
  const cylParallelToPlane = Math.abs(dot(axisW, nW)) < 1e-6;

  let bestGap = upperCutoffMm;
  let hasBest = false;
  let bestContactPt: Vec3 = p0;
  let bestNormalAtoB: Vec3 = cylIsA ? scale(nW, -1) : nW;
  let bestPenetrating = false;
  const cylBox = worldAabbOfLocal(cyl.localBounds, cylPose);

  if (cylParallelToPlane && dirWithinCylArc(scale(nW, -1))) {
    const radialReach = cyl.radius;
    const sampleTs = [0, 0.25, 0.5, 0.75, 1];
    let axisProjectsInside = false;
    let bestInsideP: Vec3 = add(p0, scale(sub(p1, p0), 0.5));

    for (const t of sampleTs) {
      const pt = add(p0, scale(sub(p1, p0), t));
      const rel = sub(pt, oW);
      if (pointInFaceLoops2D(plane.loops, dot(rel, e1W), dot(rel, e2W))) {
        axisProjectsInside = true;
        bestInsideP = pt;
        break;
      }
    }

    if (!axisProjectsInside) {
      for (const [ea, eb] of plane.edges3) {
        const aw = toWorldPoint(planePose, ea);
        const bw = toWorldPoint(planePose, eb);
        const aProj = sub(aw, scale(nW, dot(sub(aw, oW), nW)));
        const bProj = sub(bw, scale(nW, dot(sub(bw, oW), nW)));
        const p0Proj = sub(p0, scale(nW, d0));
        const p1Proj = sub(p1, scale(nW, d1));
        const seg = closestPointsSegments3D(p0Proj, p1Proj, aProj, bProj);
        if (seg.dist < 1e-7) {
          axisProjectsInside = true;
          bestInsideP = add(p0, scale(sub(p1, p0), seg.s));
          break;
        }
      }
    }

    if (axisProjectsInside) {
      if (d0 >= -cyl.radius - 1e-4) {
        const gap = d0 - radialReach;
        const contactPtOnCyl = sub(bestInsideP, scale(nW, radialReach));
        const contactPtLocalPlane = toLocalPoint(planePose, contactPtOnCyl);
        const penetratesPlaneBody = gap < -1e-9 && (d0 >= 0 || isPointStrictlyInsidePreparedBody(planeBody, contactPtLocalPlane));
        if (gap >= -1e-9 || penetratesPlaneBody) {
          bestGap = gap;
          hasBest = true;
          bestContactPt = contactPtOnCyl;
          bestNormalAtoB = cylIsA ? scale(nW, -1) : nW;
          bestPenetrating = penetratesPlaneBody;
        }
      }
    }
  } else if (!cylParallelToPlane) {
    const axisDotN = dot(axisW, nW);
    const perp = sub(scale(axisW, axisDotN), nW);
    const lenPerp = len(perp);
    const rimDir: Vec3 = lenPerp > 1e-9 ? scale(perp, 1 / lenPerp) : scale(nW, -1);
    if (dirWithinCylArc(rimDir)) {
      const rimOffset: Vec3 = lenPerp > 1e-9 ? scale(rimDir, cyl.radius) : [0, 0, 0];
      const candidates: Vec3[] = [p0, p1];
      if (d0 * d1 <= 0 && Math.abs(d1 - d0) > 1e-12) {
        const tCross = clamp(-d0 / (d1 - d0), 0, 1);
        candidates.push(add(p0, scale(sub(p1, p0), tCross)));
      }
      for (const pt of candidates) {
        const rimPt = add(pt, rimOffset);
        const relRim = sub(rimPt, oW);
        if (!pointInFaceLoops2D(plane.loops, dot(relRim, e1W), dot(relRim, e2W))) continue;
        const gap = dot(relRim, nW);
        let penetrating = false;
        if (gap < -1e-9) {
          penetrating = isPointStrictlyInsidePreparedBody(planeBody, toLocalPoint(planePose, rimPt));
          if (!penetrating) continue;
        }
        if (gap < bestGap) {
          bestGap = gap;
          hasBest = true;
          bestContactPt = rimPt;
          bestNormalAtoB = cylIsA ? scale(nW, -1) : nW;
          bestPenetrating = penetrating;
        }
      }
    }
  }

  for (const edge of plane.analyticEdges) {
    if (edge.kind === 'line') {
      const aw = toWorldPoint(planePose, edge.a);
      const bw = toWorldPoint(planePose, edge.b);
      if (
        Number.isFinite(bestGap)
        && (Math.max(aw[0], bw[0]) < cylBox.min[0] - bestGap || Math.min(aw[0], bw[0]) > cylBox.max[0] + bestGap
          || Math.max(aw[1], bw[1]) < cylBox.min[1] - bestGap || Math.min(aw[1], bw[1]) > cylBox.max[1] + bestGap
          || Math.max(aw[2], bw[2]) < cylBox.min[2] - bestGap || Math.min(aw[2], bw[2]) > cylBox.max[2] + bestGap)
      ) {
        continue;
      }
      const seg = closestPointsSegments3D(p0, p1, aw, bw);
      const diff = sub(seg.q, seg.p);
      const axialComp = dot(diff, axisW);
      const radVec = sub(diff, scale(axisW, axialComp));
      if (!dirWithinCylArc(radVec)) continue;
      const radDist = len(radVec);
      let gap: number;
      let normalCylToPlane: Vec3;
      if (Math.abs(axialComp) <= 1e-7) {
        gap = radDist - cyl.radius;
        normalCylToPlane = radDist > 1e-12 ? scale(radVec, 1 / radDist) : scale(nW, -1);
      } else {
        const rGap = Math.max(0, radDist - cyl.radius);
        gap = Math.hypot(rGap, Math.abs(axialComp));
        normalCylToPlane = safeUnit(diff, scale(nW, -1));
      }
      if (gap < bestGap) {
        bestGap = gap;
          hasBest = true;
        bestContactPt = seg.q;
        bestNormalAtoB = cylIsA ? normalCylToPlane : scale(normalCylToPlane, -1);
        bestPenetrating = gap < -1e-9;
      }
    } else {
      const cArcW = toWorldPoint(planePose, edge.center);
      const rPad = edge.radius + (Number.isFinite(bestGap) ? Math.max(0, bestGap) : 0);
      if (
        Number.isFinite(bestGap)
        && (cArcW[0] + rPad < cylBox.min[0] || cArcW[0] - rPad > cylBox.max[0]
          || cArcW[1] + rPad < cylBox.min[1] || cArcW[1] - rPad > cylBox.max[1]
          || cArcW[2] + rPad < cylBox.min[2] || cArcW[2] - rPad > cylBox.max[2])
      ) {
        continue;
      }
      const nArcW = safeUnit(toWorldDir(planePose, edge.normal));
      const e1ArcW = safeUnit(toWorldDir(planePose, edge.e1));
      const e2ArcW = safeUnit(toWorldDir(planePose, edge.e2));
      const p0Plane = dot(sub(p0, cArcW), nArcW);
      const p1Plane = dot(sub(p1, cArcW), nArcW);
      let tAxis = 0.5;
      if (Math.abs(p1Plane - p0Plane) > 1e-12) {
        tAxis = clamp(-p0Plane / (p1Plane - p0Plane), 0, 1);
      }
      const pNear = add(p0, scale(sub(p1, p0), tAxis));
      const rel = sub(pNear, cArcW);
      const hArc = dot(rel, nArcW);
      const radInPlane = sub(rel, scale(nArcW, hArc));
      const radLen = len(radInPlane);
      let qArc: Vec3;
      if (radLen > 1e-12) {
        let ang = Math.atan2(dot(radInPlane, e2ArcW), dot(radInPlane, e1ArcW));
        if (ang < 0) ang += 2 * Math.PI;
        if (edge.sweep >= 2 * Math.PI - 1e-6 || ang <= edge.sweep + 1e-6) {
          qArc = add(cArcW, scale(radInPlane, edge.radius / radLen));
        } else {
          const aw = toWorldPoint(planePose, edge.a);
          const bw = toWorldPoint(planePose, edge.b);
          qArc = len(sub(pNear, aw)) <= len(sub(pNear, bw)) ? aw : bw;
        }
      } else {
        qArc = toWorldPoint(planePose, edge.a);
      }
      const segPt = closestPointOnSegment3D(qArc, p0, p1);
      const diff = sub(qArc, segPt.q);
      const axialComp = dot(diff, axisW);
      const radVec = sub(diff, scale(axisW, axialComp));
      if (!dirWithinCylArc(sub(qArc, cCylW))) continue;
      const radDist = len(radVec);
      let gap: number;
      let normalCylToPlane: Vec3;
      if (Math.abs(axialComp) <= 1e-7) {
        gap = radDist - cyl.radius;
        normalCylToPlane = radDist > 1e-12 ? scale(radVec, 1 / radDist) : scale(nW, -1);
      } else {
        const rGap = Math.max(0, radDist - cyl.radius);
        gap = Math.hypot(rGap, Math.abs(axialComp));
        normalCylToPlane = safeUnit(diff, scale(nW, -1));
      }
      if (gap < bestGap) {
        bestGap = gap;
          hasBest = true;
        bestContactPt = qArc;
        bestNormalAtoB = cylIsA ? normalCylToPlane : scale(normalCylToPlane, -1);
        bestPenetrating = gap < -1e-9;
      }
    }
  }

  if (!hasBest || !Number.isFinite(bestGap)) return null;
  return {
    signedClearanceMm: bestGap,
    penetrating: bestPenetrating,
    contactPoint: bestContactPt,
    contactNormal: safeUnit(bestNormalAtoB),
    method: 'analytic-cyl-plane',
  };
}

function worldAabbOfLocal(b: { readonly min: Vec3; readonly max: Vec3 }, pose: ContactPose): { readonly min: Vec3; readonly max: Vec3 } {
  const cx = 0.5 * (b.min[0] + b.max[0]);
  const cy = 0.5 * (b.min[1] + b.max[1]);
  const cz = 0.5 * (b.min[2] + b.max[2]);
  const hx = 0.5 * (b.max[0] - b.min[0]);
  const hy = 0.5 * (b.max[1] - b.min[1]);
  const hz = 0.5 * (b.max[2] - b.min[2]);
  const M = pose.matrix;
  const wx = pose.position[0] + M[0] * cx + M[1] * cy + M[2] * cz;
  const wy = pose.position[1] + M[3] * cx + M[4] * cy + M[5] * cz;
  const wz = pose.position[2] + M[6] * cx + M[7] * cy + M[8] * cz;
  const ex = Math.abs(M[0]) * hx + Math.abs(M[1]) * hy + Math.abs(M[2]) * hz;
  const ey = Math.abs(M[3]) * hx + Math.abs(M[4]) * hy + Math.abs(M[5]) * hz;
  const ez = Math.abs(M[6]) * hx + Math.abs(M[7]) * hy + Math.abs(M[8]) * hz;
  return { min: [wx - ex, wy - ey, wz - ez], max: [wx + ex, wy + ey, wz + ez] };
}

function evalPlaneVsPlane(
  pA: PreparedPlaneFace,
  poseA: ContactPose,
  pB: PreparedPlaneFace,
  poseB: ContactPose,
  upperCutoffMm = Infinity,
): RawContactCandidate | null {
  let bestDist = upperCutoffMm;
  let found = false;
  let bestPtA: Vec3 = toWorldPoint(poseA, pA.origin);
  let bestPtB: Vec3 = toWorldPoint(poseB, pB.origin);
  let bestNormal: Vec3 = safeUnit(toWorldDir(poseA, pA.normal));

  const nAW = safeUnit(toWorldDir(poseA, pA.normal));
  const nBW = safeUnit(toWorldDir(poseB, pB.normal));
  if (
    dot(nAW, nBW) > 1 - 1e-6
    && (pA.edges3.length > 64 || pB.edges3.length > 64)
    && Number.isFinite(upperCutoffMm)
  ) {
    const oAW = toWorldPoint(poseA, pA.origin);
    const oBW = toWorldPoint(poseB, pB.origin);
    const planeSep = Math.abs(dot(sub(oBW, oAW), nAW));
    if (planeSep <= 1e-5 || planeSep >= upperCutoffMm - 1e-6) {
      return null;
    }
  }

  const boxA = worldAabbOfLocal(pA.localBounds, poseA);
  const boxB = worldAabbOfLocal(pB.localBounds, poseB);

  const inBoxWithMargin = (p: Vec3, box: { readonly min: Vec3; readonly max: Vec3 }, m: number): boolean =>
    !(
      p[0] < box.min[0] - m || p[0] > box.max[0] + m
      || p[1] < box.min[1] - m || p[1] > box.max[1] + m
      || p[2] < box.min[2] - m || p[2] > box.max[2] + m
    );

  for (const vA of pA.vertices3) {
    const vw = toWorldPoint(poseA, vA);
    if (Number.isFinite(bestDist) && !inBoxWithMargin(vw, boxB, bestDist + 1e-4)) continue;
    const c = closestPointOnWorldPlaneFace(vw, pB, poseB);
    if (c.dist < bestDist) {
      bestDist = c.dist;
      found = true;
      bestPtA = vw;
      bestPtB = c.q;
      const diff = sub(c.q, vw);
      bestNormal = len(diff) > 1e-10 ? safeUnit(diff) : scale(c.worldNormal, -1);
    }
  }
  for (const vB of pB.vertices3) {
    const vw = toWorldPoint(poseB, vB);
    if (Number.isFinite(bestDist) && !inBoxWithMargin(vw, boxA, bestDist + 1e-4)) continue;
    const c = closestPointOnWorldPlaneFace(vw, pA, poseA);
    if (c.dist < bestDist) {
      bestDist = c.dist;
      found = true;
      bestPtA = c.q;
      bestPtB = vw;
      const diff = sub(vw, c.q);
      bestNormal = len(diff) > 1e-10 ? safeUnit(diff) : c.worldNormal;
    }
  }

  const edgesBWorld: { readonly b0: Vec3; readonly b1: Vec3; readonly minX: number; readonly maxX: number; readonly minY: number; readonly maxY: number; readonly minZ: number; readonly maxZ: number }[] = [];
  for (const [lb0, lb1] of pB.edges3) {
    const b0 = toWorldPoint(poseB, lb0);
    const b1 = toWorldPoint(poseB, lb1);
    const minX = Math.min(b0[0], b1[0]), maxX = Math.max(b0[0], b1[0]);
    const minY = Math.min(b0[1], b1[1]), maxY = Math.max(b0[1], b1[1]);
    const minZ = Math.min(b0[2], b1[2]), maxZ = Math.max(b0[2], b1[2]);
    if (
      Number.isFinite(bestDist)
      && (maxX < boxA.min[0] - bestDist || minX > boxA.max[0] + bestDist
        || maxY < boxA.min[1] - bestDist || minY > boxA.max[1] + bestDist
        || maxZ < boxA.min[2] - bestDist || minZ > boxA.max[2] + bestDist)
    ) {
      continue;
    }
    edgesBWorld.push({ b0, b1, minX, maxX, minY, maxY, minZ, maxZ });
  }

  if (edgesBWorld.length > 0) {
    for (const [a0, a1] of pA.edges3) {
      const wa0 = toWorldPoint(poseA, a0);
      const wa1 = toWorldPoint(poseA, a1);
      const aMinX = Math.min(wa0[0], wa1[0]), aMaxX = Math.max(wa0[0], wa1[0]);
      const aMinY = Math.min(wa0[1], wa1[1]), aMaxY = Math.max(wa0[1], wa1[1]);
      const aMinZ = Math.min(wa0[2], wa1[2]), aMaxZ = Math.max(wa0[2], wa1[2]);
      if (
        Number.isFinite(bestDist)
        && (aMaxX < boxB.min[0] - bestDist || aMinX > boxB.max[0] + bestDist
          || aMaxY < boxB.min[1] - bestDist || aMinY > boxB.max[1] + bestDist
          || aMaxZ < boxB.min[2] - bestDist || aMinZ > boxB.max[2] + bestDist)
      ) {
        continue;
      }
      for (let j = 0; j < edgesBWorld.length; j++) {
        const eb = edgesBWorld[j];
        if (
          Number.isFinite(bestDist)
          && (aMaxX < eb.minX - bestDist || aMinX > eb.maxX + bestDist
            || aMaxY < eb.minY - bestDist || aMinY > eb.maxY + bestDist
            || aMaxZ < eb.minZ - bestDist || aMinZ > eb.maxZ + bestDist)
        ) {
          continue;
        }
        const seg = closestPointsSegments3D(wa0, wa1, eb.b0, eb.b1);
        if (seg.dist < bestDist) {
          bestDist = seg.dist;
          found = true;
          bestPtA = seg.p;
          bestPtB = seg.q;
          const diff = sub(seg.q, seg.p);
          bestNormal = len(diff) > 1e-10 ? safeUnit(diff) : nAW;
        }
      }
    }
  }

  if (!found || !Number.isFinite(bestDist)) return null;
  return {
    signedClearanceMm: bestDist,
    penetrating: false,
    contactPoint: scale(add(bestPtA, bestPtB), 0.5),
    contactNormal: bestNormal,
    method: 'analytic-plane-plane',
  };
}

/**
 * Exact Newton-Raphson closest-point projection from a finite cylinder axis onto a NURBS surface
 * (e.g. smooth NURBS cam wall against a roller follower, or involute tooth flank against a gear tip arc).
 */
function evalNurbsVsExternalCylinder(
  nurbsFace: PreparedNurbsFace,
  nurbsPose: ContactPose,
  cyl: PreparedCylinderFace,
  cylPose: ContactPose,
  nurbsIsA: boolean,
  nurbsBody: PreparedContactBody,
): RawContactCandidate | null {
  if (cyl.outward < 0) return null;

  const cylCenterW = toWorldPoint(cylPose, cyl.center);
  const cylAxisW = safeUnit(toWorldDir(cylPose, cyl.axis));
  const cylE1W = safeUnit(toWorldDir(cylPose, cyl.e1));
  const cylE2W = safeUnit(toWorldDir(cylPose, cyl.e2));
  const cylP0W = add(cylCenterW, scale(cylAxisW, cyl.vMin));
  const cylP1W = add(cylCenterW, scale(cylAxisW, cyl.vMax));
  const p0L = toLocalPoint(nurbsPose, cylP0W);
  const p1L = toLocalPoint(nurbsPose, cylP1W);
  const cylCenterL = toLocalPoint(nurbsPose, cylCenterW);
  const cylAxisL = safeUnit(toLocalDir(nurbsPose, cylAxisW));
  const cylE1L = safeUnit(toLocalDir(nurbsPose, cylE1W));
  const cylE2L = safeUnit(toLocalDir(nurbsPose, cylE2W));
  const segDir = sub(p1L, p0L);
  const segLen2 = dot(segDir, segDir);

  const projectToAxisSegment = (pt: Vec3): Vec3 => {
    if (segLen2 <= 1e-18) return p0L;
    const t = clamp(dot(sub(pt, p0L), segDir) / segLen2, 0, 1);
    return add(p0L, scale(segDir, t));
  };

  const pointWithinCylSpan = (ptLocal: Vec3): boolean => {
    if (cyl.fullCircle) return true;
    const d = sub(ptLocal, cylCenterL);
    const rad = sub(d, scale(cylAxisL, dot(d, cylAxisL)));
    if (len(rad) <= 1e-9) return true;
    const th = Math.atan2(dot(rad, cylE2L), dot(rad, cylE1L));
    return angleWithinSpan(th, cyl.thetaMin, cyl.thetaMax, 3e-3);
  };

  const scored: { readonly sample: typeof nurbsFace.samples[number]; readonly dist: number }[] = [];
  for (const s of nurbsFace.samples) {
    if (!pointWithinCylSpan(s.p)) continue;
    const q = projectToAxisSegment(s.p);
    const diff = sub(q, s.p);
    const dotN = dot(diff, s.n);
    // Reject far-side flanks facing away from the cylinder axis unless the axis lies near/inside the body
    if (dotN < 0 && len(diff) > cyl.radius + 1.0 && !isPointStrictlyInsidePreparedBody(nurbsBody, q)) {
      continue;
    }
    scored.push({ sample: s, dist: len(diff) });
  }
  if (scored.length === 0) return null;
  scored.sort((a, b) => a.dist - b.dist);
  const seeds = scored.slice(0, 4);

  const [u0, u1] = nurbsFace.uRange;
  const [v0, v1] = nurbsFace.vRange;
  let bestSignedGap = Infinity;
  let bestPtLocal: Vec3 = seeds[0].sample.p;
  let bestNormLocal: Vec3 = seeds[0].sample.n;

  for (const seed of seeds) {
    let u = seed.sample.u;
    let v = seed.sample.v;
    let prevDist2 = Infinity;

    for (let iter = 0; iter < 20; iter++) {
      const ev = evaluateNurbsPointAndNormal(nurbsFace.surface, nurbsFace.sign, u, v, nurbsFace.uRange, nurbsFace.vRange);
      const q = projectToAxisSegment(ev.p);
      const r = sub(ev.p, q);
      const dist2 = dot(r, r);

      const gU = dot(r, ev.pu);
      const gV = dot(r, ev.pv);
      if (Math.hypot(gU, gV) < 1e-11) break;

      const hUU = dot(ev.pu, ev.pu) + 1e-10;
      const hUV = dot(ev.pu, ev.pv);
      const hVV = dot(ev.pv, ev.pv) + 1e-10;
      const det = hUU * hVV - hUV * hUV;
      if (Math.abs(det) < 1e-18) break;

      const du = -(hVV * gU - hUV * gV) / det;
      const dv = -(-hUV * gU + hUU * gV) / det;

      let step = 1.0;
      let accepted = false;
      for (let ls = 0; ls < 8; ls++) {
        const nu = clamp(u + step * du, u0, u1);
        const nv = clamp(v + step * dv, v0, v1);
        const pTry = evaluateSurface(nurbsFace.surface, nu, nv) as Vec3;
        const qTry = projectToAxisSegment(pTry);
        const d2Try = dot(sub(pTry, qTry), sub(pTry, qTry));
        if (d2Try < dist2 || d2Try < prevDist2) {
          u = nu;
          v = nv;
          prevDist2 = d2Try;
          accepted = true;
          break;
        }
        step *= 0.5;
      }
      if (!accepted || (Math.abs(step * du) < 1e-12 && Math.abs(step * dv) < 1e-12)) break;
    }

    const ev = evaluateNurbsPointAndNormal(nurbsFace.surface, nurbsFace.sign, u, v, nurbsFace.uRange, nurbsFace.vRange);
    if (!pointWithinCylSpan(ev.p)) continue;
    const q = projectToAxisSegment(ev.p);
    const diff = sub(q, ev.p);
    const eucDist = len(diff);
    const dotN = dot(diff, ev.n);
    // Negative axis distance is valid ONLY when the cylinder axis `q` itself lies strictly inside `nurbsBody`.
    if (dotN < 0 && !isPointStrictlyInsidePreparedBody(nurbsBody, q)) {
      continue;
    }
    // Also verify cylinder rim point along -diff lies inside `nurbsBody` when gap < 0 on non-convex solids
    const signedAxisDist = dotN >= 0 ? eucDist : -eucDist;
    const signedGap = signedAxisDist - cyl.radius;
    if (signedGap < -1e-9 && dotN >= 0) {
      const rimDir = eucDist > 1e-12 ? scale(diff, -1 / eucDist) : scale(ev.n, -1);
      const rimPtLocal = add(q, scale(rimDir, cyl.radius));
      if (!pointWithinCylSpan(rimPtLocal) || !isPointStrictlyInsidePreparedBody(nurbsBody, rimPtLocal)) {
        continue;
      }
    }

    if (signedGap < bestSignedGap) {
      bestSignedGap = signedGap;
      bestPtLocal = ev.p;
      bestNormLocal = eucDist > 1e-10 && dotN >= 0 ? scale(diff, 1 / eucDist) : ev.n;
    }
  }

  if (!Number.isFinite(bestSignedGap)) return null;
  const contactPtW = toWorldPoint(nurbsPose, bestPtLocal);
  const normNurbsToCylW = safeUnit(toWorldDir(nurbsPose, bestNormLocal));
  return {
    signedClearanceMm: bestSignedGap,
    penetrating: bestSignedGap < -1e-9,
    contactPoint: contactPtW,
    contactNormal: nurbsIsA ? normNurbsToCylW : scale(normNurbsToCylW, -1),
    method: 'analytic-nurbs',
  };
}

/**
 * Exact Newton-Raphson support-point evaluation between a NURBS surface (e.g. smooth cam)
 * and a bounded opposing planar face (e.g. flat-faced follower).
 */
function evalNurbsVsPlane(
  nurbsFace: PreparedNurbsFace,
  nurbsPose: ContactPose,
  plane: PreparedPlaneFace,
  planePose: ContactPose,
  nurbsIsA: boolean,
  nurbsBody: PreparedContactBody,
  planeBody: PreparedContactBody,
): RawContactCandidate | null {
  const oW = toWorldPoint(planePose, plane.origin);
  const nW = safeUnit(toWorldDir(planePose, plane.normal));
  const e1W = safeUnit(toWorldDir(planePose, plane.e1));
  const e2W = safeUnit(toWorldDir(planePose, plane.e2));

  const oL = toLocalPoint(nurbsPose, oW);
  const nL = safeUnit(toLocalDir(nurbsPose, nW));

  // Strictly opposing surface normal filter (`dot < -0.15` rejects orthogonal side-wall vs axial cap planes)
  const candidates: { readonly u: number; readonly v: number; readonly h: number }[] = [];
  for (const s of nurbsFace.samples) {
    if (dot(s.n, nL) > -0.15) continue;
    const h = dot(sub(s.p, oL), nL);
    const pw = toWorldPoint(nurbsPose, s.p);
    const rel = sub(pw, oW);
    if (pointInFaceLoops2D(plane.loops, dot(rel, e1W), dot(rel, e2W))) {
      candidates.push({ u: s.u, v: s.v, h });
    }
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.h - b.h);
  const topSeeds = candidates.slice(0, 2);

  const [u0, u1] = nurbsFace.uRange;
  const [v0, v1] = nurbsFace.vRange;
  const uSpan = u1 - u0;
  const vSpan = v1 - v0;
  let bestH = Infinity;
  let bestPtLocal: Vec3 = [0, 0, 0];
  let hasBest = false;

  for (const seed of topSeeds) {
    let u = seed.u;
    let v = seed.v;
    let hCur = seed.h;
    const hu = Math.max(1e-6, 1e-4 * uSpan);
    const hv = Math.max(1e-6, 1e-4 * vSpan);

    for (let iter = 0; iter < 14; iter++) {
      const ev = evaluateNurbsPointAndNormal(nurbsFace.surface, nurbsFace.sign, u, v, nurbsFace.uRange, nurbsFace.vRange);
      const gU = dot(ev.pu, nL);
      const gV = dot(ev.pv, nL);
      if (Math.hypot(gU, gV) < 1e-11) break;

      const evUp = evaluateNurbsPointAndNormal(nurbsFace.surface, nurbsFace.sign, clamp(u + hu, u0, u1), v, nurbsFace.uRange, nurbsFace.vRange);
      const evUm = evaluateNurbsPointAndNormal(nurbsFace.surface, nurbsFace.sign, clamp(u - hu, u0, u1), v, nurbsFace.uRange, nurbsFace.vRange);
      const hUU = (dot(evUp.pu, nL) - dot(evUm.pu, nL)) / Math.max(1e-12, clamp(u + hu, u0, u1) - clamp(u - hu, u0, u1));

      const evVp = evaluateNurbsPointAndNormal(nurbsFace.surface, nurbsFace.sign, u, clamp(v + hv, v0, v1), nurbsFace.uRange, nurbsFace.vRange);
      const evVm = evaluateNurbsPointAndNormal(nurbsFace.surface, nurbsFace.sign, u, clamp(v - hv, v0, v1), nurbsFace.uRange, nurbsFace.vRange);
      const hVV = (dot(evVp.pv, nL) - dot(evVm.pv, nL)) / Math.max(1e-12, clamp(v + hv, v0, v1) - clamp(v - hv, v0, v1));

      const du = hUU > 1e-9 ? -gU / hUU : -gU * (0.05 * uSpan) / Math.max(1, Math.abs(gU));
      const dv = hVV > 1e-9 ? -gV / hVV : -gV * (0.05 * vSpan) / Math.max(1, Math.abs(gV));

      let step = 1.0;
      let accepted = false;
      for (let ls = 0; ls < 10; ls++) {
        const nu = clamp(u + step * du, u0, u1);
        const nv = clamp(v + step * dv, v0, v1);
        const evTry = evaluateNurbsPointAndNormal(nurbsFace.surface, nurbsFace.sign, nu, nv, nurbsFace.uRange, nurbsFace.vRange);
        if (dot(evTry.n, nL) > -0.1) {
          step *= 0.5;
          continue;
        }
        const hTry = dot(sub(evTry.p, oL), nL);
        const pwTry = toWorldPoint(nurbsPose, evTry.p);
        const relTry = sub(pwTry, oW);
        if (hTry < hCur && pointInFaceLoops2D(plane.loops, dot(relTry, e1W), dot(relTry, e2W))) {
          u = nu;
          v = nv;
          hCur = hTry;
          accepted = true;
          break;
        }
        step *= 0.5;
      }
      if (!accepted || (Math.abs(step * du) < 1e-12 && Math.abs(step * dv) < 1e-12)) break;
    }

    const evFinal = evaluateNurbsPointAndNormal(nurbsFace.surface, nurbsFace.sign, u, v, nurbsFace.uRange, nurbsFace.vRange);
    if (dot(evFinal.n, nL) <= -0.1 && hCur < bestH) {
      bestH = hCur;
      bestPtLocal = evFinal.p;
      hasBest = true;
    }
  }

  if (!hasBest || !Number.isFinite(bestH)) return null;
  const contactPtW = toWorldPoint(nurbsPose, bestPtLocal);
  if (bestH < -1e-9) {
    const projOnPlaneW = sub(contactPtW, scale(nW, bestH));
    const penetratesPlaneSolid = isPointStrictlyInsidePreparedBody(planeBody, toLocalPoint(planePose, contactPtW));
    const planeInsideNurbs = isPointStrictlyInsidePreparedBody(nurbsBody, toLocalPoint(nurbsPose, projOnPlaneW));
    if (!penetratesPlaneSolid && !planeInsideNurbs) return null;
    if (!planeInsideNurbs) {
      const depth = -bestH;
      for (const otherPlane of planeBody.planes) {
        if (otherPlane === plane) continue;
        const cOther = closestPointOnWorldPlaneFace(contactPtW, otherPlane, planePose);
        if (cOther.inside2D && cOther.signedPlaneDist < 0 && -cOther.signedPlaneDist < depth - 1e-5) {
          return null;
        }
      }
    }
  }
  return {
    signedClearanceMm: bestH,
    penetrating: bestH < -1e-9,
    contactPoint: contactPtW,
    contactNormal: nurbsIsA ? scale(nW, -1) : nW,
    method: 'analytic-nurbs',
  };
}

function projectPointOntoNurbsLocal(
  nurbs: PreparedNurbsFace,
  targetLocal: Vec3,
  uSeed: number,
  vSeed: number,
  maxIter = 8,
): { readonly u: number; readonly v: number; readonly p: Vec3; readonly n: Vec3; readonly dist: number } {
  const [u0, u1] = nurbs.uRange;
  const [v0, v1] = nurbs.vRange;
  let u = clamp(uSeed, u0, u1);
  let v = clamp(vSeed, v0, v1);

  if (nurbs.linearInV) {
    const pv = nurbs.pvConst;
    const pvNorm2 = dot(pv, pv);
    for (let iter = 0; iter < maxIter; iter++) {
      // Exact closed-form v projection along the linear ruling at current u
      if (pvNorm2 > 1e-18) {
        const pAtV = evaluateSurface(nurbs.surface, u, v) as Vec3;
        const dv = dot(sub(targetLocal, pAtV), pv) / pvNorm2;
        v = clamp(v + dv, v0, v1);
      }
      const ev = evaluateNurbsFastWithPv(nurbs.surface, nurbs.sign, u, v, nurbs.uRange, nurbs.vRange, pv);
      const r = sub(ev.p, targetLocal);
      const dist2 = dot(r, r);
      const gU = dot(r, ev.pu);
      if (Math.abs(gU) < 1e-11) {
        return { u, v, p: ev.p, n: ev.n, dist: Math.sqrt(dist2) };
      }
      const hUU = dot(ev.pu, ev.pu) + 1e-10;
      const du = -gU / hUU;
      let step = 1.0;
      let accepted = false;
      for (let ls = 0; ls < 5; ls++) {
        const nu = clamp(u + step * du, u0, u1);
        if (Math.abs(nu - u) < 1e-13) break;
        const pTry = evaluateSurface(nurbs.surface, nu, v) as Vec3;
        const d2Try = dot(sub(pTry, targetLocal), sub(pTry, targetLocal));
        if (d2Try < dist2 - 1e-18) {
          u = nu;
          accepted = true;
          break;
        }
        step *= 0.5;
      }
      if (!accepted) break;
    }
    if (pvNorm2 > 1e-18) {
      const pAtV = evaluateSurface(nurbs.surface, u, v) as Vec3;
      v = clamp(v + dot(sub(targetLocal, pAtV), pv) / pvNorm2, v0, v1);
    }
    const evFinal = evaluateNurbsFastWithPv(nurbs.surface, nurbs.sign, u, v, nurbs.uRange, nurbs.vRange, pv);
    return { u, v, p: evFinal.p, n: evFinal.n, dist: len(sub(targetLocal, evFinal.p)) };
  }

  for (let iter = 0; iter < maxIter; iter++) {
    const ev = evaluateNurbsPointAndNormal(nurbs.surface, nurbs.sign, u, v, nurbs.uRange, nurbs.vRange);
    const r = sub(ev.p, targetLocal);
    const dist2 = dot(r, r);
    const gU = dot(r, ev.pu);
    const gV = dot(r, ev.pv);
    if (Math.hypot(gU, gV) < 1e-11) break;

    const hUU = dot(ev.pu, ev.pu) + 1e-10;
    const hUV = dot(ev.pu, ev.pv);
    const hVV = dot(ev.pv, ev.pv) + 1e-10;
    const det = hUU * hVV - hUV * hUV;
    if (Math.abs(det) < 1e-18) break;

    const du = -(hVV * gU - hUV * gV) / det;
    const dv = -(-hUV * gU + hUU * gV) / det;

    let step = 1.0;
    let accepted = false;
    for (let ls = 0; ls < 5; ls++) {
      const nu = clamp(u + step * du, u0, u1);
      const nv = clamp(v + step * dv, v0, v1);
      const pTry = evaluateSurface(nurbs.surface, nu, nv) as Vec3;
      const d2Try = dot(sub(pTry, targetLocal), sub(pTry, targetLocal));
      if (d2Try < dist2 - 1e-18) {
        u = nu;
        v = nv;
        accepted = true;
        break;
      }
      step *= 0.5;
    }
    if (!accepted || (Math.abs(step * du) < 1e-12 && Math.abs(step * dv) < 1e-12)) break;
  }

  const evFinal = evaluateNurbsPointAndNormal(nurbs.surface, nurbs.sign, u, v, nurbs.uRange, nurbs.vRange);
  return { u, v, p: evFinal.p, n: evFinal.n, dist: len(sub(targetLocal, evFinal.p)) };
}

/**
 * Directed exact NURBS-vs-NURBS opposing-surface signed clearance & penetration evaluator:
 * optimizes `(uSrc, vSrc)` on `srcFace` minimizing signed orthogonal distance to `dstFace`
 * (smoothly crossing `0` into negative penetration depth when `srcFace` enters `dstBody`).
 */
function evalNurbsVsNurbsDirected(
  dstFace: PreparedNurbsFace,
  dstPose: ContactPose,
  dstBody: PreparedContactBody,
  srcFace: PreparedNurbsFace,
  srcPose: ContactPose,
  dstIsA: boolean,
  upperCutoffMm: number,
): RawContactCandidate | null {
  const toDstPoint = (pSrc: Vec3): Vec3 => toLocalPoint(dstPose, toWorldPoint(srcPose, pSrc));
  const toDstDir = (dSrc: Vec3): Vec3 => toLocalDir(dstPose, toWorldDir(srcPose, dSrc));

  const [uS0, uS1] = srcFace.uRange;
  const [vS0, vS1] = srcFace.vRange;
  const [vD0, vD1] = dstFace.vRange;

  // Check if both NURBS surfaces are extruded along parallel axes (e.g. parallel-axis involute gears & cams)
  let parallelExtruded = false;
  let fixedVSrc = 0.5 * (vS0 + vS1);
  let axialGap = 0;
  if (srcFace.linearInV && dstFace.linearInV) {
    const pvSrcInDst = toDstDir(srcFace.pvConst);
    const pvDst = dstFace.pvConst;
    const lS = len(pvSrcInDst);
    const lD = len(pvDst);
    if (lS > 1e-9 && lD > 1e-9 && len(cross(pvSrcInDst, pvDst)) <= 1e-5 * lS * lD) {
      parallelExtruded = true;
      const axisUnit = scale(pvDst, 1 / lD);
      const dstOrigin = dstFace.samples[0].p;
      const dZ0 = 0;
      const dZ1 = lD * (vD1 - vD0);
      const dLo = Math.min(dZ0, dZ1);
      const dHi = Math.max(dZ0, dZ1);

      const sRef0 = toDstPoint(srcFace.samples[0].p);
      const zS0 = dot(sub(sRef0, dstOrigin), axisUnit);
      const slopeS = dot(pvSrcInDst, axisUnit);
      const zS1 = zS0 + slopeS * (vS1 - vS0);
      const sLo = Math.min(zS0, zS1);
      const sHi = Math.max(zS0, zS1);

      const ovLo = Math.max(dLo, sLo);
      const ovHi = Math.min(dHi, sHi);
      if (ovHi < ovLo) {
        axialGap = ovLo - ovHi;
        if (axialGap > upperCutoffMm + 1e-5) return null;
      }
      const targetZ = 0.5 * (ovLo + ovHi);
      if (Math.abs(slopeS) > 1e-12) {
        fixedVSrc = clamp(vS0 + (targetZ - zS0) / slopeS, vS0, vS1);
      }
    }
  }

  const srcPool = srcFace.midSamples.length >= 4 ? srcFace.midSamples : srcFace.samples;
  const dstPool = dstFace.midSamples.length >= 4 ? dstFace.midSamples : dstFace.samples;

  // Shift midSamples along linear v to fixedVSrc so 3D distances directly match the axial overlap plane!
  const vMidSrc = 0.5 * (vS0 + vS1);
  const vShiftSrc = srcFace.linearInV ? scale(srcFace.pvConst, fixedVSrc - vMidSrc) : ([0, 0, 0] as Vec3);
  const vMidDst = 0.5 * (vD0 + vD1);
  let fixedVDst = vMidDst;
  if (parallelExtruded) {
    const lD = len(dstFace.pvConst);
    const axisUnit = scale(dstFace.pvConst, 1 / lD);
    const sampleSrcInDst = toDstPoint(add(srcPool[0].p, vShiftSrc));
    const zInDst = dot(sub(sampleSrcInDst, dstFace.samples[0].p), axisUnit);
    fixedVDst = clamp(vD0 + zInDst / lD, vD0, vD1);
  }
  const vShiftDst = dstFace.linearInV ? scale(dstFace.pvConst, fixedVDst - vMidDst) : ([0, 0, 0] as Vec3);

  const seedPairs: {
    readonly uSrc: number;
    readonly vSrc: number;
    readonly uDst: number;
    readonly vDst: number;
    readonly dist2: number;
  }[] = [];

  let minSeedDist2 = Infinity;
  for (let i = 0; i < srcPool.length; i++) {
    const s = srcPool[i];
    const pInDst = toDstPoint(add(s.p, vShiftSrc));
    const nInDst = safeUnit(toDstDir(s.n));
    let bestD2 = Infinity;
    let bestDst: NurbsSeedSample | null = null;
    for (let j = 0; j < dstPool.length; j++) {
      const ds = dstPool[j];
      if (dot(ds.n, nInDst) > -0.2) continue;
      const d = sub(pInDst, add(ds.p, vShiftDst));
      const d2 = dot(d, d);
      if (d2 < bestD2) {
        bestD2 = d2;
        bestDst = ds;
      }
    }
    if (bestDst) {
      if (bestD2 < minSeedDist2) minSeedDist2 = bestD2;
      seedPairs.push({
        uSrc: s.u,
        vSrc: parallelExtruded ? fixedVSrc : s.v,
        uDst: bestDst.u,
        vDst: parallelExtruded ? fixedVDst : bestDst.v,
        dist2: bestD2,
      });
    }
  }

  if (seedPairs.length === 0) return null;

  // Coarse grid lower-bound cutoff: skips non-active tooth flanks in O(1) with zero NURBS evaluations!
  const stepSlack = srcFace.sampleStepBound + dstFace.sampleStepBound;
  if (Math.sqrt(minSeedDist2) - stepSlack > upperCutoffMm + 1e-4) {
    return null;
  }

  seedPairs.sort((a, b) => a.dist2 - b.dist2);
  const topSeeds = [seedPairs[0]];
  const uSpanS = uS1 - uS0;
  for (let k = 1; k < seedPairs.length; k++) {
    const cand = seedPairs[k];
    if (Math.sqrt(cand.dist2) > Math.sqrt(seedPairs[0].dist2) + stepSlack) break;
    if (Math.abs(cand.uSrc - seedPairs[0].uSrc) > 0.22 * uSpanS) {
      topSeeds.push(cand);
      break;
    }
  }

  const srcPvOpt = srcFace.linearInV ? srcFace.pvConst : undefined;

  const evalSignedAt = (uS: number, vS: number, uDHint: number, vDHint: number) => {
    const evS = evaluateNurbsFastWithPv(srcFace.surface, srcFace.sign, uS, vS, srcFace.uRange, srcFace.vRange, srcPvOpt);
    const pInDst = toDstPoint(evS.p);
    const nInDst = safeUnit(toDstDir(evS.n));
    const puInDst = toDstDir(evS.pu);
    const pvInDst = toDstDir(evS.pv);

    const proj = projectPointOntoNurbsLocal(dstFace, pInDst, uDHint, vDHint, 6);
    if (dot(proj.n, nInDst) > -0.15) {
      return null;
    }

    const diff = sub(pInDst, proj.p); // dst -> src
    const euc = len(diff);
    const dotN = dot(diff, proj.n);

    let signedGap: number;
    let gradDirInDst: Vec3;
    if (dotN < -1e-9) {
      if (!isPointStrictlyInsidePreparedBody(dstBody, pInDst)) {
        return null;
      }
      signedGap = -euc;
      gradDirInDst = euc > 1e-10 ? scale(diff, -1 / euc) : proj.n;
    } else if (euc > 1e-7 && isPointStrictlyInsidePreparedBody(dstBody, pInDst)) {
      signedGap = -euc;
      gradDirInDst = scale(diff, -1 / euc);
    } else {
      signedGap = euc;
      gradDirInDst = euc > 1e-10 ? scale(diff, 1 / euc) : proj.n;
    }

    return {
      signedGap,
      pDst: proj.p,
      pSrcInDst: pInDst,
      nDstToSrc: euc > 1e-9 && signedGap >= 0 ? scale(diff, 1 / euc) : proj.n,
      uDst: proj.u,
      vDst: proj.v,
      gU: dot(gradDirInDst, puInDst),
      gV: parallelExtruded ? 0 : dot(gradDirInDst, pvInDst),
      metricU: dot(puInDst, puInDst) + 1e-8,
      metricV: dot(pvInDst, pvInDst) + 1e-8,
    };
  };

  let bestGap = Infinity;
  let bestContactPtW: Vec3 = [0, 0, 0];
  let bestNormalAtoBW: Vec3 = [1, 0, 0];

  for (const seed of topSeeds) {
    let uS = seed.uSrc;
    let vS = seed.vSrc;
    let uD = seed.uDst;
    let vD = seed.vDst;
    let cur = evalSignedAt(uS, vS, uD, vD);
    if (!cur) continue;

    let prevUS = NaN;
    let prevGU = NaN;
    let prevVS = NaN;
    let prevGV = NaN;

    for (let iter = 0; iter < 10; iter++) {
      uD = cur.uDst;
      vD = cur.vDst;
      if (Math.hypot(cur.gU, cur.gV) < 1e-10) break;

      // Secant curvature update (0 extra surface evaluations per outer step!)
      let du = -cur.gU / cur.metricU;
      if (Number.isFinite(prevUS) && Math.abs(uS - prevUS) > 1e-11) {
        const secH = (cur.gU - prevGU) / (uS - prevUS);
        if (secH > 1e-6) du = -cur.gU / secH;
      }
      let dv = 0;
      if (!parallelExtruded) {
        dv = -cur.gV / cur.metricV;
        if (Number.isFinite(prevVS) && Math.abs(vS - prevVS) > 1e-11) {
          const secHV = (cur.gV - prevGV) / (vS - prevVS);
          if (secHV > 1e-6) dv = -cur.gV / secHV;
        }
      }

      const maxDu = 0.25 * (uS1 - uS0);
      const maxDv = 0.25 * (vS1 - vS0);
      du = clamp(du, -maxDu, maxDu);
      dv = clamp(dv, -maxDv, maxDv);

      let step = 1.0;
      let accepted = false;
      const oldUS = uS;
      const oldGU = cur.gU;
      const oldVS = vS;
      const oldGV = cur.gV;
      for (let ls = 0; ls < 6; ls++) {
        const nu = clamp(uS + step * du, uS0, uS1);
        const nv = parallelExtruded ? vS : clamp(vS + step * dv, vS0, vS1);
        if (Math.abs(nu - uS) < 1e-13 && Math.abs(nv - vS) < 1e-13) break;
        const cand = evalSignedAt(nu, nv, uD, vD);
        if (cand && cand.signedGap < cur.signedGap - 1e-14) {
          prevUS = oldUS;
          prevGU = oldGU;
          prevVS = oldVS;
          prevGV = oldGV;
          uS = nu;
          vS = nv;
          cur = cand;
          accepted = true;
          break;
        }
        step *= 0.5;
      }
      if (!accepted) break;
    }

    if (cur.signedGap < bestGap) {
      bestGap = cur.signedGap;
      const midInDst = scale(add(cur.pDst, cur.pSrcInDst), 0.5);
      bestContactPtW = toWorldPoint(dstPose, midInDst);
      const normDstToSrcW = safeUnit(toWorldDir(dstPose, cur.nDstToSrc));
      bestNormalAtoBW = dstIsA ? normDstToSrcW : scale(normDstToSrcW, -1);
    }
  }

  if (!Number.isFinite(bestGap)) return null;
  return {
    signedClearanceMm: bestGap,
    penetrating: bestGap < -1e-9,
    contactPoint: bestContactPtW,
    contactNormal: bestNormalAtoBW,
    method: 'analytic-nurbs',
  };
}

function evalNurbsVsNurbs(
  nA: PreparedNurbsFace,
  poseA: ContactPose,
  bodyA: PreparedContactBody,
  nB: PreparedNurbsFace,
  poseB: ContactPose,
  bodyB: PreparedContactBody,
  upperCutoffMm: number,
): RawContactCandidate | null {
  const c1 = evalNurbsVsNurbsDirected(nA, poseA, bodyA, nB, poseB, true, upperCutoffMm);
  const nextCutoff = c1 ? (c1.penetrating ? 0 : Math.min(upperCutoffMm, c1.signedClearanceMm)) : upperCutoffMm;
  const c2 = evalNurbsVsNurbsDirected(nB, poseB, bodyB, nA, poseA, false, nextCutoff);
  if (!c1) return c2;
  if (!c2) return c1;
  return c2.signedClearanceMm < c1.signedClearanceMm ? c2 : c1;
}

/**
 * Evaluate exact signed clearance, contact point, and contact normal between two prepared
 * B-Rep bodies at arbitrary 3D rigid poses `(poseA, poseB)` using exact analytic surface geometry.
 */
export function evaluateBrepContactPair(
  bodyA: PreparedContactBody,
  poseA: ContactPose,
  bodyB: PreparedContactBody,
  poseB: ContactPose,
): ContactPairEvaluation {
  const pair: ContactSetPair = [bodyA.id, bodyB.id];

  let bestPositive = null as RawContactCandidate | null;
  let bestPenetrating = null as RawContactCandidate | null;
  const currentUpperCutoff = (): number => (bestPenetrating !== null ? 0 : (bestPositive !== null ? bestPositive.signedClearanceMm : Infinity));

  const record = (cand: RawContactCandidate | null): void => {
    if (!cand || !Number.isFinite(cand.signedClearanceMm)) return;
    if (cand.penetrating && cand.signedClearanceMm < 0) {
      if (!bestPenetrating || cand.signedClearanceMm < bestPenetrating.signedClearanceMm) {
        bestPenetrating = cand;
      }
    } else if (!bestPositive || cand.signedClearanceMm < bestPositive.signedClearanceMm) {
      bestPositive = cand;
    }
  };

  // Prunes disjoint face pairs whose world AABB separation already exceeds the closest known gap
  // (or immediately skips ANY disjoint pair once penetration is already detected!).
  const canSkipDisjointFacePair = (gapBound: number): boolean => {
    if (gapBound <= 1e-6) return false;
    if (bestPenetrating !== null) return true;
    return bestPositive !== null && gapBound >= bestPositive.signedClearanceMm - 1e-6;
  };

  // 1. Cylinder <-> Cylinder (exact parallel/skew external & internal bore/slot walls)
  for (const cA of bodyA.cylinders) {
    for (const cB of bodyB.cylinders) {
      const gap = worldAabbGapBound(cA.localBounds, poseA, cB.localBounds, poseB);
      if (canSkipDisjointFacePair(gap)) continue;
      const candCC = evalCylinderVsCylinder(cA, poseA, cB, poseB);
      if (
        candCC
        && candCC.penetrating
        && (!cA.fullCircle || !cB.fullCircle)
        && !isPointStrictlyInsidePreparedBody(bodyA, toLocalPoint(poseA, candCC.contactPoint))
        && !isPointStrictlyInsidePreparedBody(bodyB, toLocalPoint(poseB, candCC.contactPoint))
      ) {
        continue;
      }
      record(candCC);
    }
  }

  // 2. NURBS Surface <-> NURBS Surface (sorted by AABB proximity so active mesh-zone flanks prune all distant faces!)
  if (bodyA.nurbs.length > 0 && bodyB.nurbs.length > 0) {
    const nurbsPairs: { readonly nA: PreparedNurbsFace; readonly nB: PreparedNurbsFace; readonly gap: number }[] = [];
    for (const nA of bodyA.nurbs) {
      for (const nB of bodyB.nurbs) {
        const gap = worldAabbGapBound(nA.localBounds, poseA, nB.localBounds, poseB);
        if (canSkipDisjointFacePair(gap)) continue;
        nurbsPairs.push({ nA, nB, gap });
      }
    }
    nurbsPairs.sort((a, b) => a.gap - b.gap);
    for (const np of nurbsPairs) {
      if (canSkipDisjointFacePair(np.gap)) break;
      const upperCutoff = currentUpperCutoff();
      record(evalNurbsVsNurbs(np.nA, poseA, bodyA, np.nB, poseB, bodyB, upperCutoff));
    }
  }

  // 3. External Cylinder <-> Bounded Planar Face
  for (const cA of bodyA.cylinders) {
    if (cA.outward < 0) continue;
    for (const pB of bodyB.planes) {
      const gap = worldAabbGapBound(cA.localBounds, poseA, pB.localBounds, poseB);
      if (canSkipDisjointFacePair(gap)) continue;
      const upperCutoff = currentUpperCutoff();
      record(evalExternalCylinderVsPlane(cA, poseA, bodyA, pB, poseB, true, bodyB, upperCutoff));
    }
  }
  for (const cB of bodyB.cylinders) {
    if (cB.outward < 0) continue;
    for (const pA of bodyA.planes) {
      const gap = worldAabbGapBound(cB.localBounds, poseB, pA.localBounds, poseA);
      if (canSkipDisjointFacePair(gap)) continue;
      const upperCutoff = currentUpperCutoff();
      record(evalExternalCylinderVsPlane(cB, poseB, bodyB, pA, poseA, false, bodyA, upperCutoff));
    }
  }

  // 4. NURBS Surface <-> External Cylinder & Bounded Planar Face (smooth NURBS cams & gear tips)
  for (const nA of bodyA.nurbs) {
    for (const cB of bodyB.cylinders) {
      if (cB.outward < 0) continue;
      const gap = worldAabbGapBound(nA.localBounds, poseA, cB.localBounds, poseB);
      if (canSkipDisjointFacePair(gap)) continue;
      record(evalNurbsVsExternalCylinder(nA, poseA, cB, poseB, true, bodyA));
    }
    for (const pB of bodyB.planes) {
      const gap = worldAabbGapBound(nA.localBounds, poseA, pB.localBounds, poseB);
      if (canSkipDisjointFacePair(gap)) continue;
      record(evalNurbsVsPlane(nA, poseA, pB, poseB, true, bodyA, bodyB));
    }
  }
  for (const nB of bodyB.nurbs) {
    for (const cA of bodyA.cylinders) {
      if (cA.outward < 0) continue;
      const gap = worldAabbGapBound(nB.localBounds, poseB, cA.localBounds, poseA);
      if (canSkipDisjointFacePair(gap)) continue;
      record(evalNurbsVsExternalCylinder(nB, poseB, cA, poseA, false, bodyB));
    }
    for (const pA of bodyA.planes) {
      const gap = worldAabbGapBound(nB.localBounds, poseB, pA.localBounds, poseA);
      if (canSkipDisjointFacePair(gap)) continue;
      record(evalNurbsVsPlane(nB, poseB, pA, poseA, false, bodyB, bodyA));
    }
  }

  // 5. Bounded Planar Face <-> Bounded Planar Face (polyhedral stops, stepped blocks, ratchets)
  if (!bestPenetrating) {
    for (const pA of bodyA.planes) {
      for (const pB of bodyB.planes) {
        const gap = worldAabbGapBound(pA.localBounds, poseA, pB.localBounds, poseB);
        if (canSkipDisjointFacePair(gap)) continue;
        const cutoff = currentUpperCutoff();
        record(evalPlaneVsPlane(pA, poseA, pB, poseB, cutoff));
      }
    }
  }

  // 6. General point-in-solid penetration verification (gated by world AABB overlap!)
  const bodyAabbGap = worldAabbGapBound(bodyA.localBounds, poseA, bodyB.localBounds, poseB);
  if (!bestPenetrating && bodyAabbGap <= 1e-6) {
    let maxDepth = 0;
    let penPt: Vec3 | null = null;
    let penNormal: Vec3 = [1, 0, 0];

    for (const sA of bodyA.samplePoints) {
      const pW = toWorldPoint(poseA, sA);
      const pInB = toLocalPoint(poseB, pW);
      if (isPointStrictlyInsidePreparedBody(bodyB, pInB)) {
        let nearest = Infinity;
        let nB: Vec3 = [1, 0, 0];
        for (const fB of bodyB.planes) {
          const c = closestPointOnWorldPlaneFace(pW, fB, poseB);
          if (c.dist < nearest) {
            nearest = c.dist;
            nB = scale(c.worldNormal, -1);
          }
        }
        for (const cB of bodyB.cylinders) {
          const cW = toWorldPoint(poseB, cB.center);
          const aW = safeUnit(toWorldDir(poseB, cB.axis));
          const diff = sub(pW, cW);
          const rad = sub(diff, scale(aW, dot(diff, aW)));
          const d = Math.abs(cB.radius - len(rad));
          if (d < nearest) {
            nearest = d;
            nB = scale(safeUnit(rad), -cB.outward);
          }
        }
        const depth = Number.isFinite(nearest) && nearest > 1e-7 ? nearest : 1e-4;
        if (depth > maxDepth) {
          maxDepth = depth;
          penPt = pW;
          penNormal = nB;
        }
      }
    }

    for (const sB of bodyB.samplePoints) {
      const pW = toWorldPoint(poseB, sB);
      const pInA = toLocalPoint(poseA, pW);
      if (isPointStrictlyInsidePreparedBody(bodyA, pInA)) {
        let nearest = Infinity;
        let nA: Vec3 = [1, 0, 0];
        for (const fA of bodyA.planes) {
          const c = closestPointOnWorldPlaneFace(pW, fA, poseA);
          if (c.dist < nearest) {
            nearest = c.dist;
            nA = c.worldNormal;
          }
        }
        for (const cA of bodyA.cylinders) {
          const cW = toWorldPoint(poseA, cA.center);
          const aW = safeUnit(toWorldDir(poseA, cA.axis));
          const diff = sub(pW, cW);
          const rad = sub(diff, scale(aW, dot(diff, aW)));
          const d = Math.abs(cA.radius - len(rad));
          if (d < nearest) {
            nearest = d;
            nA = scale(safeUnit(rad), cA.outward);
          }
        }
        const depth = Number.isFinite(nearest) && nearest > 1e-7 ? nearest : 1e-4;
        if (depth > maxDepth) {
          maxDepth = depth;
          penPt = pW;
          penNormal = nA;
        }
      }
    }

    if (penPt !== null && maxDepth > 0) {
      const fallbackMethod = (bestPositive as RawContactCandidate | null)?.method ?? 'brep-mesh';
      bestPenetrating = {
        signedClearanceMm: -maxDepth,
        penetrating: true,
        contactPoint: penPt,
        contactNormal: safeUnit(penNormal),
        method: fallbackMethod,
      };
    }
  }

  const chosen = bestPenetrating ?? bestPositive;
  if (!chosen) {
    return {
      pair,
      signedClearanceMm: Infinity,
      penetrating: false,
      contactPoint: toWorldPoint(poseA, bodyA.centerLocal),
      contactNormal: [1, 0, 0],
      method: 'brep-mesh',
    };
  }
  return {
    pair,
    signedClearanceMm: chosen.signedClearanceMm,
    penetrating: chosen.penetrating,
    contactPoint: chosen.contactPoint,
    contactNormal: chosen.contactNormal,
    method: chosen.method,
  };
}

/**
 * Measure exact 3D B-Rep intersection volume (mm^3) between two solids at their world poses
 * using the kernel's `booleanAnalytic(..., 'intersection')` and `brepMassProperties`.
 * Returns `0` when the solids are disjoint or tangent with zero overlap volume.
 */
export function measureBrepInterferenceVolumeMm3(
  brepA: Brep,
  poseA: ContactPose,
  brepB: Brep,
  poseB: ContactPose,
): number {
  try {
    const worldA = transformBrep(brepA, { matrix: [...poseA.matrix], offset: [...poseA.position] });
    const worldB = transformBrep(brepB, { matrix: [...poseB.matrix], offset: [...poseB.position] });
    const bA = brepEnclosingBounds(worldA);
    const bB = brepEnclosingBounds(worldB);
    for (let k = 0; k < 3; k++) {
      if (bA.max[k] < bB.min[k] - 1e-7 || bB.max[k] < bA.min[k] - 1e-7) return 0;
    }
    const inter = booleanAnalytic(worldA, worldB, 'intersection', { id: 'contact_inter_check' });
    if (!inter || inter.faces.length === 0) return 0;
    const mp = brepMassProperties(inter, 2.7);
    return Number.isFinite(mp.volume) && mp.volume > 0 ? mp.volume : 0;
  } catch {
    return 0;
  }
}

// ---------------------------------------------------------------------------
// Mechanism Contact-Stop Sweep Solver
// ---------------------------------------------------------------------------

export function poseOfBody(poses: readonly SolvedBodyPose[], id: string): ContactPose | null {
  const p = poses.find(s => s.id === id);
  return p ? { position: p.position, matrix: p.matrix } : null;
}
