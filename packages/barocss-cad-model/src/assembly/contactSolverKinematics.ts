import { type Brep, type SurfaceD2Result } from '@barocss/cad';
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
  wrapOrClampNurbsU,
  nurbsUParamDistance,
  evaluatePreparedNurbsD1Into,
} from './contactSolverGeometry';
import {
  pointInFaceLoops2D,
  closestPointsSegments3D,
  closestPointOnSegment3D,
  closestPointOnWorldPlaneFace,
  isPointStrictlyInsidePreparedBody,
  isPointStrictlyInsidePreparedBodyXYZ,
  type RawContactCandidate,
  evalCylinderVsCylinder,
} from './contactSolverPairs';

const KIN_D1_CYL = new Float64Array(12);
const KIN_D0_CYL = new Float64Array(3);
const KIN_D1_PLANE = new Float64Array(12);
const KIN_D1_PROJ = new Float64Array(12);
const KIN_D0_PROJ = new Float64Array(3);
const KIN_D1_NN = new Float64Array(12);
const PLANE_V_CROSSINGS: number[] = [];

const warmPlaneUvCache = new WeakMap<PreparedNurbsFace, WeakMap<PreparedPlaneFace, [number, number]>>();
const warmCylUvCache = new WeakMap<PreparedNurbsFace, WeakMap<PreparedCylinderFace, [number, number]>>();

function getWarmPlaneUv(nurbs: PreparedNurbsFace, plane: PreparedPlaneFace): [number, number] | undefined {
  return warmPlaneUvCache.get(nurbs)?.get(plane);
}

function setWarmPlaneUv(nurbs: PreparedNurbsFace, plane: PreparedPlaneFace, u: number, v: number): void {
  let inner = warmPlaneUvCache.get(nurbs);
  if (!inner) {
    inner = new WeakMap();
    warmPlaneUvCache.set(nurbs, inner);
  }
  const slot = inner.get(plane);
  if (slot) {
    slot[0] = u;
    slot[1] = v;
  } else {
    inner.set(plane, [u, v]);
  }
}

function getWarmCylUv(nurbs: PreparedNurbsFace, cyl: PreparedCylinderFace): [number, number] | undefined {
  return warmCylUvCache.get(nurbs)?.get(cyl);
}

function setWarmCylUv(nurbs: PreparedNurbsFace, cyl: PreparedCylinderFace, u: number, v: number): void {
  let inner = warmCylUvCache.get(nurbs);
  if (!inner) {
    inner = new WeakMap();
    warmCylUvCache.set(nurbs, inner);
  }
  const slot = inner.get(cyl);
  if (slot) {
    slot[0] = u;
    slot[1] = v;
  } else {
    inner.set(cyl, [u, v]);
  }
}

function safeEvalNurbsD2(face: PreparedNurbsFace, u: number, v: number): SurfaceD2Result | null {
  if (!face.evalD2) return null;
  const cu = wrapOrClampNurbsU(face, u);
  const cv = clamp(v, face.vRange[0], face.vRange[1]);
  try {
    return face.evalD2(cu, cv);
  } catch {
    return null;
  }
}

/** Regularized 2x2 SPD Newton step minimizing objective with gradient `(gU, gV)` and symmetric Hessian `[hUU, hUV; hUV, hVV]`. */
function solveRegularized2x2Step(
  gU: number,
  gV: number,
  hUU: number,
  hUV: number,
  hVV: number,
  maxDu: number,
  maxDv: number,
  outStep: Float64Array,
): void {
  const tr = hUU + hVV;
  const df = hUU - hVV;
  const disc = Math.hypot(df, 2 * hUV);
  const lambdaMin = 0.5 * (tr - disc);
  const scaleMag = Math.max(1, 0.5 * (Math.abs(tr) + disc));
  const reg = lambdaMin < 1e-6 * scaleMag ? (1e-6 * scaleMag - lambdaMin) + 1e-5 * scaleMag : 1e-10;
  const a11 = hUU + reg;
  const a22 = hVV + reg;
  const det = a11 * a22 - hUV * hUV;
  if (!(det > 1e-24)) {
    outStep[0] = 0;
    outStep[1] = 0;
    return;
  }
  let du = -(a22 * gU - hUV * gV) / det;
  let dv = -(-hUV * gU + a11 * gV) / det;
  const sU = Math.abs(du) > maxDu ? maxDu / Math.abs(du) : 1;
  const sV = Math.abs(dv) > maxDv ? maxDv / Math.abs(dv) : 1;
  const s = sU < sV ? sU : sV;
  if (s < 1) {
    du *= s;
    dv *= s;
  }
  outStep[0] = du;
  outStep[1] = dv;
}

const NEWTON_STEP_2D = new Float64Array(2);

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

  const MA = poseA.matrix, PA = poseA.position;
  const MB = poseB.matrix, PB = poseB.position;

  for (let i = 0; i < pA.vertices3.length; i++) {
    const vA = pA.vertices3[i];
    const vx = PA[0] + MA[0] * vA[0] + MA[1] * vA[1] + MA[2] * vA[2];
    const vy = PA[1] + MA[3] * vA[0] + MA[4] * vA[1] + MA[5] * vA[2];
    const vz = PA[2] + MA[6] * vA[0] + MA[7] * vA[1] + MA[8] * vA[2];
    if (Number.isFinite(bestDist)) {
      const m = bestDist + 1e-4;
      if (
        vx < boxB.min[0] - m || vx > boxB.max[0] + m
        || vy < boxB.min[1] - m || vy > boxB.max[1] + m
        || vz < boxB.min[2] - m || vz > boxB.max[2] + m
      ) {
        continue;
      }
    }
    const vw: Vec3 = [vx, vy, vz];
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
  for (let i = 0; i < pB.vertices3.length; i++) {
    const vB = pB.vertices3[i];
    const vx = PB[0] + MB[0] * vB[0] + MB[1] * vB[1] + MB[2] * vB[2];
    const vy = PB[1] + MB[3] * vB[0] + MB[4] * vB[1] + MB[5] * vB[2];
    const vz = PB[2] + MB[6] * vB[0] + MB[7] * vB[1] + MB[8] * vB[2];
    if (Number.isFinite(bestDist)) {
      const m = bestDist + 1e-4;
      if (
        vx < boxA.min[0] - m || vx > boxA.max[0] + m
        || vy < boxA.min[1] - m || vy > boxA.max[1] + m
        || vz < boxA.min[2] - m || vz > boxA.max[2] + m
      ) {
        continue;
      }
    }
    const vw: Vec3 = [vx, vy, vz];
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
  for (let i = 0; i < pB.edges3.length; i++) {
    const [lb0, lb1] = pB.edges3[i];
    const b0x = PB[0] + MB[0] * lb0[0] + MB[1] * lb0[1] + MB[2] * lb0[2];
    const b0y = PB[1] + MB[3] * lb0[0] + MB[4] * lb0[1] + MB[5] * lb0[2];
    const b0z = PB[2] + MB[6] * lb0[0] + MB[7] * lb0[1] + MB[8] * lb0[2];
    const b1x = PB[0] + MB[0] * lb1[0] + MB[1] * lb1[1] + MB[2] * lb1[2];
    const b1y = PB[1] + MB[3] * lb1[0] + MB[4] * lb1[1] + MB[5] * lb1[2];
    const b1z = PB[2] + MB[6] * lb1[0] + MB[7] * lb1[1] + MB[8] * lb1[2];
    const minX = b0x < b1x ? b0x : b1x, maxX = b0x > b1x ? b0x : b1x;
    const minY = b0y < b1y ? b0y : b1y, maxY = b0y > b1y ? b0y : b1y;
    const minZ = b0z < b1z ? b0z : b1z, maxZ = b0z > b1z ? b0z : b1z;
    if (
      Number.isFinite(bestDist)
      && (maxX < boxA.min[0] - bestDist || minX > boxA.max[0] + bestDist
        || maxY < boxA.min[1] - bestDist || minY > boxA.max[1] + bestDist
        || maxZ < boxA.min[2] - bestDist || minZ > boxA.max[2] + bestDist)
    ) {
      continue;
    }
    edgesBWorld.push({ b0: [b0x, b0y, b0z], b1: [b1x, b1y, b1z], minX, maxX, minY, maxY, minZ, maxZ });
  }

  if (edgesBWorld.length > 0) {
    for (let i = 0; i < pA.edges3.length; i++) {
      const [a0, a1] = pA.edges3[i];
      const a0x = PA[0] + MA[0] * a0[0] + MA[1] * a0[1] + MA[2] * a0[2];
      const a0y = PA[1] + MA[3] * a0[0] + MA[4] * a0[1] + MA[5] * a0[2];
      const a0z = PA[2] + MA[6] * a0[0] + MA[7] * a0[1] + MA[8] * a0[2];
      const a1x = PA[0] + MA[0] * a1[0] + MA[1] * a1[1] + MA[2] * a1[2];
      const a1y = PA[1] + MA[3] * a1[0] + MA[4] * a1[1] + MA[5] * a1[2];
      const a1z = PA[2] + MA[6] * a1[0] + MA[7] * a1[1] + MA[8] * a1[2];
      const aMinX = a0x < a1x ? a0x : a1x, aMaxX = a0x > a1x ? a0x : a1x;
      const aMinY = a0y < a1y ? a0y : a1y, aMaxY = a0y > a1y ? a0y : a1y;
      const aMinZ = a0z < a1z ? a0z : a1z, aMaxZ = a0z > a1z ? a0z : a1z;
      if (
        Number.isFinite(bestDist)
        && (aMaxX < boxB.min[0] - bestDist || aMinX > boxB.max[0] + bestDist
          || aMaxY < boxB.min[1] - bestDist || aMinY > boxB.max[1] + bestDist
          || aMaxZ < boxB.min[2] - bestDist || aMinZ > boxB.max[2] + bestDist)
      ) {
        continue;
      }
      let wa0: Vec3 | null = null;
      let wa1: Vec3 | null = null;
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
        wa0 ??= [a0x, a0y, a0z];
        wa1 ??= [a1x, a1y, a1z];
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
  upperCutoffMm = Infinity,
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
  const segDirX = p1L[0] - p0L[0];
  const segDirY = p1L[1] - p0L[1];
  const segDirZ = p1L[2] - p0L[2];
  const segLen2 = segDirX * segDirX + segDirY * segDirY + segDirZ * segDirZ;
  const invSegLen2 = segLen2 > 1e-18 ? 1 / segLen2 : 0;

  const [u0, u1] = nurbsFace.uRange;
  const [v0, v1] = nurbsFace.vRange;
  const uSpan = u1 - u0;
  const vSpan = v1 - v0;
  const vMid = 0.5 * (v0 + v1);

  const pointWithinCylSpanXYZ = (px: number, py: number, pz: number): boolean => {
    if (cyl.fullCircle) return true;
    const dx = px - cylCenterL[0];
    const dy = py - cylCenterL[1];
    const dz = pz - cylCenterL[2];
    const along = dx * cylAxisL[0] + dy * cylAxisL[1] + dz * cylAxisL[2];
    const rx = dx - cylAxisL[0] * along;
    const ry = dy - cylAxisL[1] * along;
    const rz = dz - cylAxisL[2] * along;
    if (rx * rx + ry * ry + rz * rz <= 1e-18) return true;
    const th = Math.atan2(
      rx * cylE2L[0] + ry * cylE2L[1] + rz * cylE2L[2],
      rx * cylE1L[0] + ry * cylE1L[1] + rz * cylE1L[2],
    );
    return angleWithinSpan(th, cyl.thetaMin, cyl.thetaMax, 3e-3);
  };

  // Detect parallel-extruded cam wall + parallel roller follower axis (1D u optimization at exact axial overlap v!)
  let parallelExtrudedCyl = false;
  let fixedVCyl = vMid;
  if (nurbsFace.linearInV) {
    const pv = nurbsFace.pvConst;
    const pvLen = Math.hypot(pv[0], pv[1], pv[2]);
    if (pvLen > 1e-9) {
      const cx = pv[1] * cylAxisL[2] - pv[2] * cylAxisL[1];
      const cy = pv[2] * cylAxisL[0] - pv[0] * cylAxisL[2];
      const cz = pv[0] * cylAxisL[1] - pv[1] * cylAxisL[0];
      if (Math.hypot(cx, cy, cz) <= 1e-5 * pvLen) {
        const axU0 = pv[0] / pvLen, axU1 = pv[1] / pvLen, axU2 = pv[2] / pvLen;
        const ref = nurbsFace.samples[0].p;
        const zN0 = 0;
        const zN1 = pvLen * (v1 - v0);
        const zC0 = (p0L[0] - ref[0]) * axU0 + (p0L[1] - ref[1]) * axU1 + (p0L[2] - ref[2]) * axU2;
        const zC1 = (p1L[0] - ref[0]) * axU0 + (p1L[1] - ref[1]) * axU1 + (p1L[2] - ref[2]) * axU2;
        const ovLo = Math.max(Math.min(zN0, zN1), Math.min(zC0, zC1));
        const ovHi = Math.min(Math.max(zN0, zN1), Math.max(zC0, zC1));
        if (ovHi >= ovLo - 1e-7) {
          parallelExtrudedCyl = true;
          const zMid = 0.5 * (ovLo + ovHi);
          fixedVCyl = clamp(v0 + zMid / pvLen, v0, v1);
        }
      }
    }
  }

  // Zero-allocation top-3 distinct-lobe seed scan
  const minBasinSep = 0.08 * uSpan;
  let s0U = 0, s0V = 0, s0D = Infinity;
  let s1U = 0, s1V = 0, s1D = Infinity;
  let s2U = 0, s2V = 0, s2D = Infinity;

  const insertCylSeed = (u: number, v: number, dist: number): void => {
    if (dist < s0D) {
      if (s0D < Infinity && nurbsUParamDistance(nurbsFace, u, s0U) >= minBasinSep) {
        if (s1D < Infinity && nurbsUParamDistance(nurbsFace, s0U, s1U) >= minBasinSep) {
          s2U = s1U; s2V = s1V; s2D = s1D;
        }
        s1U = s0U; s1V = s0V; s1D = s0D;
      }
      s0U = u; s0V = v; s0D = dist;
    } else if (nurbsUParamDistance(nurbsFace, u, s0U) >= minBasinSep) {
      if (dist < s1D) {
        if (s1D < Infinity && nurbsUParamDistance(nurbsFace, u, s1U) >= minBasinSep) {
          s2U = s1U; s2V = s1V; s2D = s1D;
        }
        s1U = u; s1V = v; s1D = dist;
      } else if (dist < s2D && nurbsUParamDistance(nurbsFace, u, s1U) >= minBasinSep) {
        s2U = u; s2V = v; s2D = dist;
      }
    }
  };

  if (parallelExtrudedCyl && nurbsFace.midSamples.length > 0) {
    const dvShift = fixedVCyl - vMid;
    const shX = nurbsFace.pvConst[0] * dvShift;
    const shY = nurbsFace.pvConst[1] * dvShift;
    const shZ = nurbsFace.pvConst[2] * dvShift;
    for (let i = 0; i < nurbsFace.midSamples.length; i++) {
      const s = nurbsFace.midSamples[i];
      const px = s.p[0] + shX;
      const py = s.p[1] + shY;
      const pz = s.p[2] + shZ;
      if (!pointWithinCylSpanXYZ(px, py, pz)) continue;
      const t = invSegLen2 > 0
        ? clamp(((px - p0L[0]) * segDirX + (py - p0L[1]) * segDirY + (pz - p0L[2]) * segDirZ) * invSegLen2, 0, 1)
        : 0;
      const qx = p0L[0] + segDirX * t;
      const qy = p0L[1] + segDirY * t;
      const qz = p0L[2] + segDirZ * t;
      const dx = qx - px, dy = qy - py, dz = qz - pz;
      const d = Math.hypot(dx, dy, dz);
      const dotN = dx * s.n[0] + dy * s.n[1] + dz * s.n[2];
      if (dotN < 0 && d > cyl.radius + 1.0 && !isPointStrictlyInsidePreparedBodyXYZ(nurbsBody, qx, qy, qz)) {
        continue;
      }
      insertCylSeed(s.u, fixedVCyl, d);
    }
  } else {
    for (let i = 0; i < nurbsFace.samples.length; i++) {
      const s = nurbsFace.samples[i];
      const px = s.p[0], py = s.p[1], pz = s.p[2];
      if (!pointWithinCylSpanXYZ(px, py, pz)) continue;
      const t = invSegLen2 > 0
        ? clamp(((px - p0L[0]) * segDirX + (py - p0L[1]) * segDirY + (pz - p0L[2]) * segDirZ) * invSegLen2, 0, 1)
        : 0;
      const qx = p0L[0] + segDirX * t;
      const qy = p0L[1] + segDirY * t;
      const qz = p0L[2] + segDirZ * t;
      const dx = qx - px, dy = qy - py, dz = qz - pz;
      const d = Math.hypot(dx, dy, dz);
      const dotN = dx * s.n[0] + dy * s.n[1] + dz * s.n[2];
      if (dotN < 0 && d > cyl.radius + 1.0 && !isPointStrictlyInsidePreparedBodyXYZ(nurbsBody, qx, qy, qz)) {
        continue;
      }
      insertCylSeed(s.u, s.v, d);
    }
  }

  if (!Number.isFinite(s0D)) return null;
  const conservativeBound = 1.5 * nurbsFace.sampleStepBound + 5e-2;
  if (Number.isFinite(upperCutoffMm) && s0D - cyl.radius - conservativeBound > upperCutoffMm + 1e-4) {
    return null;
  }

  let bestSignedGap = Infinity;
  let bestPtLocal: Vec3 = [0, 0, 0];
  let bestNormLocal: Vec3 = [1, 0, 0];
  let bestU = s0U;
  let bestV = s0V;

  const polishCylSeed = (uInit: number, vInit: number): void => {
    let u = wrapOrClampNurbsU(nurbsFace, uInit);
    let v = parallelExtrudedCyl ? fixedVCyl : clamp(vInit, v0, v1);
    let prevDist2 = Infinity;
    const maxDu = 0.25 * uSpan;
    const maxDv = 0.25 * Math.max(vSpan, 1e-9);

    for (let iter = 0; iter < 14; iter++) {
      const d2 = safeEvalNurbsD2(nurbsFace, u, v);
      let px: number, py: number, pz: number;
      let pux: number, puy: number, puz: number;
      let pvx: number, pvy: number, pvz: number;
      if (d2) {
        px = d2.point[0]; py = d2.point[1]; pz = d2.point[2];
        pux = d2.du[0]; puy = d2.du[1]; puz = d2.du[2];
        pvx = d2.dv[0]; pvy = d2.dv[1]; pvz = d2.dv[2];
      } else {
        evaluatePreparedNurbsD1Into(nurbsFace, u, v, KIN_D1_CYL);
        px = KIN_D1_CYL[0]; py = KIN_D1_CYL[1]; pz = KIN_D1_CYL[2];
        pux = KIN_D1_CYL[3]; puy = KIN_D1_CYL[4]; puz = KIN_D1_CYL[5];
        pvx = KIN_D1_CYL[6]; pvy = KIN_D1_CYL[7]; pvz = KIN_D1_CYL[8];
      }

      const tRaw = invSegLen2 > 0
        ? ((px - p0L[0]) * segDirX + (py - p0L[1]) * segDirY + (pz - p0L[2]) * segDirZ) * invSegLen2
        : 0;
      const t = clamp(tRaw, 0, 1);
      const qx = p0L[0] + segDirX * t;
      const qy = p0L[1] + segDirY * t;
      const qz = p0L[2] + segDirZ * t;
      const rx = px - qx, ry = py - qy, rz = pz - qz;
      const dist2 = rx * rx + ry * ry + rz * rz;

      const gU = rx * pux + ry * puy + rz * puz;
      const gV = parallelExtrudedCyl ? 0 : rx * pvx + ry * pvy + rz * pvz;
      if (Math.hypot(gU, gV) < 1e-11) break;

      // Project tangent vectors orthogonal to segment axis when t is strictly interior (0 < t < 1)
      let puxP = pux, puyP = puy, puzP = puz;
      let pvxP = pvx, pvyP = pvy, pvzP = pvz;
      if (tRaw > 0 && tRaw < 1 && invSegLen2 > 0) {
        const uDotSeg = (pux * segDirX + puy * segDirY + puz * segDirZ) * invSegLen2;
        puxP -= segDirX * uDotSeg; puyP -= segDirY * uDotSeg; puzP -= segDirZ * uDotSeg;
        if (!parallelExtrudedCyl) {
          const vDotSeg = (pvx * segDirX + pvy * segDirY + pvz * segDirZ) * invSegLen2;
          pvxP -= segDirX * vDotSeg; pvyP -= segDirY * vDotSeg; pvzP -= segDirZ * vDotSeg;
        }
      }

      let du: number;
      let dv = 0;
      if (parallelExtrudedCyl) {
        let hUU = puxP * puxP + puyP * puyP + puzP * puzP;
        if (d2) hUU += rx * d2.duu[0] + ry * d2.duu[1] + rz * d2.duu[2];
        const denom = hUU > 1e-8 ? hUU : (puxP * puxP + puyP * puyP + puzP * puzP + 1e-8);
        du = clamp(-gU / denom, -maxDu, maxDu);
      } else {
        let hUU = puxP * puxP + puyP * puyP + puzP * puzP;
        let hUV = puxP * pvxP + puyP * pvyP + puzP * pvzP;
        let hVV = pvxP * pvxP + pvyP * pvyP + pvzP * pvzP;
        if (d2) {
          hUU += rx * d2.duu[0] + ry * d2.duu[1] + rz * d2.duu[2];
          hUV += rx * d2.duv[0] + ry * d2.duv[1] + rz * d2.duv[2];
          hVV += rx * d2.dvv[0] + ry * d2.dvv[1] + rz * d2.dvv[2];
        }
        solveRegularized2x2Step(gU, gV, hUU, hUV, hVV, maxDu, maxDv, NEWTON_STEP_2D);
        du = NEWTON_STEP_2D[0];
        dv = NEWTON_STEP_2D[1];
      }

      let step = 1.0;
      let accepted = false;
      for (let ls = 0; ls < 8; ls++) {
        const nu = wrapOrClampNurbsU(nurbsFace, u + step * du);
        const nv = parallelExtrudedCyl ? fixedVCyl : clamp(v + step * dv, v0, v1);
        nurbsFace.evalD0Into(nu, nv, KIN_D0_CYL);
        const tx = KIN_D0_CYL[0], ty = KIN_D0_CYL[1], tz = KIN_D0_CYL[2];
        const tt = invSegLen2 > 0
          ? clamp(((tx - p0L[0]) * segDirX + (ty - p0L[1]) * segDirY + (tz - p0L[2]) * segDirZ) * invSegLen2, 0, 1)
          : 0;
        const ddx = tx - (p0L[0] + segDirX * tt);
        const ddy = ty - (p0L[1] + segDirY * tt);
        const ddz = tz - (p0L[2] + segDirZ * tt);
        const d2Try = ddx * ddx + ddy * ddy + ddz * ddz;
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

    evaluatePreparedNurbsD1Into(nurbsFace, u, v, KIN_D1_CYL);
    const fx = KIN_D1_CYL[0], fy = KIN_D1_CYL[1], fz = KIN_D1_CYL[2];
    if (!pointWithinCylSpanXYZ(fx, fy, fz)) return;
    const nx = KIN_D1_CYL[9], ny = KIN_D1_CYL[10], nz = KIN_D1_CYL[11];
    const tF = invSegLen2 > 0
      ? clamp(((fx - p0L[0]) * segDirX + (fy - p0L[1]) * segDirY + (fz - p0L[2]) * segDirZ) * invSegLen2, 0, 1)
      : 0;
    const qx = p0L[0] + segDirX * tF;
    const qy = p0L[1] + segDirY * tF;
    const qz = p0L[2] + segDirZ * tF;
    const diffX = qx - fx, diffY = qy - fy, diffZ = qz - fz;
    const eucDist = Math.hypot(diffX, diffY, diffZ);
    const dotN = diffX * nx + diffY * ny + diffZ * nz;
    if (dotN < 0 && !isPointStrictlyInsidePreparedBodyXYZ(nurbsBody, qx, qy, qz)) {
      return;
    }
    const signedAxisDist = dotN >= 0 ? eucDist : -eucDist;
    const signedGap = signedAxisDist - cyl.radius;
    if (signedGap < -1e-9 && dotN >= 0) {
      const invE = eucDist > 1e-12 ? -1 / eucDist : 0;
      const rdx = invE !== 0 ? diffX * invE : -nx;
      const rdy = invE !== 0 ? diffY * invE : -ny;
      const rdz = invE !== 0 ? diffZ * invE : -nz;
      const rimX = qx + rdx * cyl.radius;
      const rimY = qy + rdy * cyl.radius;
      const rimZ = qz + rdz * cyl.radius;
      if (!pointWithinCylSpanXYZ(rimX, rimY, rimZ)) {
        return;
      }
      // Guard against tessellated BVH chord sagitta (~0.01-0.06 mm inside convex analytic NURBS caps)
      // when shallow analytic penetration (< 0.25 mm) lies between the true NURBS surface and its mesh chord.
      const depth = -signedGap;
      const probeDepth = depth < 0.25 ? Math.min(0.25, 0.25 * cyl.radius) : depth;
      const wx = fx - nx * probeDepth;
      const wy = fy - ny * probeDepth;
      const wz = fz - nz * probeDepth;
      if (
        !isPointStrictlyInsidePreparedBodyXYZ(nurbsBody, rimX, rimY, rimZ)
        && !(depth < 0.25 && isPointStrictlyInsidePreparedBodyXYZ(nurbsBody, wx, wy, wz))
      ) {
        return;
      }
    }

    if (signedGap < bestSignedGap) {
      bestSignedGap = signedGap;
      bestPtLocal = [fx, fy, fz];
      bestNormLocal = eucDist > 1e-10 && dotN >= 0
        ? [diffX / eucDist, diffY / eucDist, diffZ / eucDist]
        : [nx, ny, nz];
      bestU = u;
      bestV = v;
    }
  };

  const warm = getWarmCylUv(nurbsFace, cyl);
  if (warm) {
    polishCylSeed(warm[0], parallelExtrudedCyl ? fixedVCyl : warm[1]);
  }
  if (
    !Number.isFinite(bestSignedGap)
    || (nurbsUParamDistance(nurbsFace, s0U, bestU) > 0.025 * uSpan && (s0D - cyl.radius - conservativeBound <= bestSignedGap || bestSignedGap < 0))
  ) {
    polishCylSeed(s0U, s0V);
  }
  if (Number.isFinite(s1D) && (s1D - cyl.radius - conservativeBound <= bestSignedGap || !Number.isFinite(bestSignedGap))) {
    polishCylSeed(s1U, s1V);
  }
  if (Number.isFinite(s2D) && (s2D - cyl.radius - conservativeBound <= bestSignedGap || !Number.isFinite(bestSignedGap))) {
    polishCylSeed(s2U, s2V);
  }
  // Fallback to remaining seeds if the primary basin had dotN < 0 rejected outside solid
  if (!Number.isFinite(bestSignedGap)) {
    polishCylSeed(s0U, s0V);
    if (Number.isFinite(s1D)) polishCylSeed(s1U, s1V);
    if (Number.isFinite(s2D)) polishCylSeed(s2U, s2V);
  }

  if (!Number.isFinite(bestSignedGap)) return null;
  setWarmCylUv(nurbsFace, cyl, bestU, bestV);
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
  upperCutoffMm = Infinity,
): RawContactCandidate | null {
  const oW = toWorldPoint(planePose, plane.origin);
  const nW = safeUnit(toWorldDir(planePose, plane.normal));
  const e1W = safeUnit(toWorldDir(planePose, plane.e1));
  const e2W = safeUnit(toWorldDir(planePose, plane.e2));

  const oL = toLocalPoint(nurbsPose, oW);
  const nL = safeUnit(toLocalDir(nurbsPose, nW));

  const [u0, u1] = nurbsFace.uRange;
  const [v0, v1] = nurbsFace.vRange;
  const uSpan = u1 - u0;
  const vSpan = v1 - v0;
  const vMid = 0.5 * (v0 + v1);
  const MN = nurbsPose.matrix;
  const PN = nurbsPose.position;

  const projectsInsidePlaneLoops = (lx: number, ly: number, lz: number): boolean => {
    const wx = PN[0] + MN[0] * lx + MN[1] * ly + MN[2] * lz - oW[0];
    const wy = PN[1] + MN[3] * lx + MN[4] * ly + MN[5] * lz - oW[1];
    const wz = PN[2] + MN[6] * lx + MN[7] * ly + MN[8] * lz - oW[2];
    const x2 = wx * e1W[0] + wy * e1W[1] + wz * e1W[2];
    const y2 = wx * e2W[0] + wy * e2W[1] + wz * e2W[2];
    return pointInFaceLoops2D(plane.loops, x2, y2);
  };

  const pvSlope = nurbsFace.linearInV
    ? nurbsFace.pvConst[0] * nL[0] + nurbsFace.pvConst[1] * nL[1] + nurbsFace.pvConst[2] * nL[2]
    : 0;
  const perpExtrudedPlane = nurbsFace.linearInV && Math.abs(pvSlope) <= 1e-8;

  // Strictly opposing surface normal filter (`dot < -0.15` rejects orthogonal side-wall vs axial cap planes)
  // Zero-allocation top-3 distinct-lobe seed scan
  const minBasinSep = 0.08 * uSpan;
  let s0U = 0, s0V = 0, s0H = Infinity;
  let s1U = 0, s1V = 0, s1H = Infinity;
  let s2U = 0, s2V = 0, s2H = Infinity;

  const insertPlaneSeed = (u: number, v: number, h: number): void => {
    if (h < s0H) {
      if (s0H < Infinity && nurbsUParamDistance(nurbsFace, u, s0U) >= minBasinSep) {
        if (s1H < Infinity && nurbsUParamDistance(nurbsFace, s0U, s1U) >= minBasinSep) {
          if (nurbsUParamDistance(nurbsFace, u, s1U) >= minBasinSep) {
            s2U = s1U; s2V = s1V; s2H = s1H;
          } else if (
            s2H < Infinity
            && (nurbsUParamDistance(nurbsFace, u, s2U) < minBasinSep
              || nurbsUParamDistance(nurbsFace, s0U, s2U) < minBasinSep)
          ) {
            s2H = Infinity;
          }
        }
        s1U = s0U; s1V = s0V; s1H = s0H;
      }
      s0U = u; s0V = v; s0H = h;
    } else if (nurbsUParamDistance(nurbsFace, u, s0U) >= minBasinSep) {
      if (h < s1H) {
        if (s1H < Infinity && nurbsUParamDistance(nurbsFace, u, s1U) >= minBasinSep) {
          s2U = s1U; s2V = s1V; s2H = s1H;
        }
        s1U = u; s1V = v; s1H = h;
      } else if (h < s2H && nurbsUParamDistance(nurbsFace, u, s1U) >= minBasinSep) {
        s2U = u; s2V = v; s2H = h;
      }
    }
  };

  if (perpExtrudedPlane && nurbsFace.midSamples.length > 0) {
    const pv = nurbsFace.pvConst;
    const pvWX = MN[0] * pv[0] + MN[1] * pv[1] + MN[2] * pv[2];
    const pvWY = MN[3] * pv[0] + MN[4] * pv[1] + MN[5] * pv[2];
    const pvWZ = MN[6] * pv[0] + MN[7] * pv[1] + MN[8] * pv[2];
    const pv1 = pvWX * e1W[0] + pvWY * e1W[1] + pvWZ * e1W[2];
    const pv2 = pvWX * e2W[0] + pvWY * e2W[1] + pvWZ * e2W[2];
    const pv2Len = Math.hypot(pv1, pv2);

    if (pv2Len > 1e-9) {
      const invPv2Len = 1 / pv2Len;
      const a1 = pv1 * invPv2Len;
      const a2 = pv2 * invPv2Len;
      let aSlabMin = Infinity;
      let aSlabMax = -Infinity;
      let bSlabMin = Infinity;
      let bSlabMax = -Infinity;
      for (let l = 0; l < plane.loops.length; l++) {
        const pts2 = plane.loops[l].pts2;
        for (let k = 0; k < pts2.length; k++) {
          const px = pts2[k][0];
          const py = pts2[k][1];
          const aP = px * a1 + py * a2;
          const bP = -px * a2 + py * a1;
          if (aP < aSlabMin) aSlabMin = aP;
          if (aP > aSlabMax) aSlabMax = aP;
          if (bP < bSlabMin) bSlabMin = bP;
          if (bP > bSlabMax) bSlabMax = bP;
        }
      }

      if (Number.isFinite(aSlabMin)) {
        for (let i = 0; i < nurbsFace.midSamples.length; i++) {
          const s = nurbsFace.midSamples[i];
          if (s.n[0] * nL[0] + s.n[1] * nL[1] + s.n[2] * nL[2] > -0.15) continue;
          const lx = s.p[0], ly = s.p[1], lz = s.p[2];
          const wx = PN[0] + MN[0] * lx + MN[1] * ly + MN[2] * lz - oW[0];
          const wy = PN[1] + MN[3] * lx + MN[4] * ly + MN[5] * lz - oW[1];
          const wz = PN[2] + MN[6] * lx + MN[7] * ly + MN[8] * lz - oW[2];
          const x2Mid = wx * e1W[0] + wy * e1W[1] + wz * e1W[2];
          const y2Mid = wx * e2W[0] + wy * e2W[1] + wz * e2W[2];
          const bU = -x2Mid * a2 + y2Mid * a1;
          if (bU < bSlabMin - 1e-6 || bU > bSlabMax + 1e-6) continue;
          const aMid = x2Mid * a1 + y2Mid * a2;
          const ovLo = Math.max(v0, vMid + (aSlabMin - aMid) * invPv2Len);
          const ovHi = Math.min(v1, vMid + (aSlabMax - aMid) * invPv2Len);
          if (ovHi < ovLo - 1e-7) continue;

          const h = (lx - oL[0]) * nL[0] + (ly - oL[1]) * nL[1] + (lz - oL[2]) * nL[2];
          let vSeed = clamp(0.5 * (ovLo + ovHi), v0, v1);
          let dv = vSeed - vMid;
          if (pointInFaceLoops2D(plane.loops, x2Mid + pv1 * dv, y2Mid + pv2 * dv)) {
            insertPlaneSeed(s.u, vSeed, h);
            continue;
          }

          // Exact ruling-vs-polygon crossings handle non-convex, tilted, and holed planar faces
          PLANE_V_CROSSINGS.length = 0;
          for (let l = 0; l < plane.loops.length; l++) {
            const pts2 = plane.loops[l].pts2;
            const nPts = pts2.length;
            for (let k = 0, prev = nPts - 1; k < nPts; prev = k++) {
              const pA = pts2[prev];
              const pB = pts2[k];
              const bA = -pA[0] * a2 + pA[1] * a1;
              const bB = -pB[0] * a2 + pB[1] * a1;
              if ((bA <= bU && bB > bU) || (bB <= bU && bA > bU)) {
                const t = (bU - bA) / (bB - bA);
                const aA = pA[0] * a1 + pA[1] * a2;
                const aB = pB[0] * a1 + pB[1] * a2;
                PLANE_V_CROSSINGS.push(aA + t * (aB - aA));
              }
            }
          }
          let foundV = false;
          if (PLANE_V_CROSSINGS.length >= 2) {
            PLANE_V_CROSSINGS.sort((x, y) => x - y);
            for (let k = 0; k + 1 < PLANE_V_CROSSINGS.length; k += 2) {
              const cLo = Math.max(ovLo, vMid + (PLANE_V_CROSSINGS[k] - aMid) * invPv2Len);
              const cHi = Math.min(ovHi, vMid + (PLANE_V_CROSSINGS[k + 1] - aMid) * invPv2Len);
              if (cHi >= cLo - 1e-9) {
                const vCand = clamp(0.5 * (cLo + cHi), v0, v1);
                dv = vCand - vMid;
                if (pointInFaceLoops2D(plane.loops, x2Mid + pv1 * dv, y2Mid + pv2 * dv)) {
                  vSeed = vCand;
                  foundV = true;
                  break;
                }
              }
            }
          }
          if (!foundV) {
            const vLo = clamp(ovLo, v0, v1);
            dv = vLo - vMid;
            if (pointInFaceLoops2D(plane.loops, x2Mid + pv1 * dv, y2Mid + pv2 * dv)) {
              vSeed = vLo;
              foundV = true;
            } else {
              const vHi = clamp(ovHi, v0, v1);
              dv = vHi - vMid;
              if (pointInFaceLoops2D(plane.loops, x2Mid + pv1 * dv, y2Mid + pv2 * dv)) {
                vSeed = vHi;
                foundV = true;
              }
            }
          }
          if (foundV) insertPlaneSeed(s.u, vSeed, h);
        }
      }
    } else {
      for (let i = 0; i < nurbsFace.midSamples.length; i++) {
        const s = nurbsFace.midSamples[i];
        if (s.n[0] * nL[0] + s.n[1] * nL[1] + s.n[2] * nL[2] > -0.15) continue;
        if (projectsInsidePlaneLoops(s.p[0], s.p[1], s.p[2])) {
          const h = (s.p[0] - oL[0]) * nL[0] + (s.p[1] - oL[1]) * nL[1] + (s.p[2] - oL[2]) * nL[2];
          insertPlaneSeed(s.u, vMid, h);
        }
      }
    }
  } else {
    for (let i = 0; i < nurbsFace.samples.length; i++) {
      const s = nurbsFace.samples[i];
      if (s.n[0] * nL[0] + s.n[1] * nL[1] + s.n[2] * nL[2] > -0.15) continue;
      const h = (s.p[0] - oL[0]) * nL[0] + (s.p[1] - oL[1]) * nL[1] + (s.p[2] - oL[2]) * nL[2];
      if (projectsInsidePlaneLoops(s.p[0], s.p[1], s.p[2])) {
        insertPlaneSeed(s.u, s.v, h);
      }
    }
  }

  if (!Number.isFinite(s0H)) return null;
  const conservativeBound = 1.5 * nurbsFace.sampleStepBound + 5e-2;
  if (Number.isFinite(upperCutoffMm) && s0H - conservativeBound > upperCutoffMm + 1e-4) {
    return null;
  }

  let bestH = Infinity;
  let bestPtLocal: Vec3 = [0, 0, 0];
  let hasBest = false;
  let bestU = s0U;
  let bestV = s0V;

  const polishPlaneSeed = (uInit: number, vInit: number): void => {
    let u = wrapOrClampNurbsU(nurbsFace, uInit);
    let v = clamp(vInit, v0, v1);
    evaluatePreparedNurbsD1Into(nurbsFace, u, v, KIN_D1_PLANE);
    if (KIN_D1_PLANE[9] * nL[0] + KIN_D1_PLANE[10] * nL[1] + KIN_D1_PLANE[11] * nL[2] > -0.1) return;
    if (!projectsInsidePlaneLoops(KIN_D1_PLANE[0], KIN_D1_PLANE[1], KIN_D1_PLANE[2])) return;
    let hCur = (KIN_D1_PLANE[0] - oL[0]) * nL[0] + (KIN_D1_PLANE[1] - oL[1]) * nL[1] + (KIN_D1_PLANE[2] - oL[2]) * nL[2];

    const maxDu = 0.2 * uSpan;
    const maxDv = 0.2 * Math.max(vSpan, 1e-9);

    for (let iter = 0; iter < 12; iter++) {
      const gU = KIN_D1_PLANE[3] * nL[0] + KIN_D1_PLANE[4] * nL[1] + KIN_D1_PLANE[5] * nL[2];
      const gV = perpExtrudedPlane ? 0 : KIN_D1_PLANE[6] * nL[0] + KIN_D1_PLANE[7] * nL[1] + KIN_D1_PLANE[8] * nL[2];
      if (Math.hypot(gU, gV) < 1e-11) break;

      const d2 = safeEvalNurbsD2(nurbsFace, u, v);
      let du: number;
      let dv = 0;
      if (perpExtrudedPlane) {
        if (d2) {
          const hUU = d2.duu[0] * nL[0] + d2.duu[1] * nL[1] + d2.duu[2] * nL[2];
          du = hUU > 1e-8
            ? clamp(-gU / hUU, -maxDu, maxDu)
            : -gU * (0.05 * uSpan) / Math.max(1, Math.abs(gU));
        } else {
          du = -gU * (0.05 * uSpan) / Math.max(1, Math.abs(gU));
        }
      } else if (d2) {
        const hUU = d2.duu[0] * nL[0] + d2.duu[1] * nL[1] + d2.duu[2] * nL[2];
        const hUV = d2.duv[0] * nL[0] + d2.duv[1] * nL[1] + d2.duv[2] * nL[2];
        const hVV = d2.dvv[0] * nL[0] + d2.dvv[1] * nL[1] + d2.dvv[2] * nL[2];
        if (hUU > 1e-8 && (hVV > 1e-8 || Math.abs(gV) < 1e-11)) {
          solveRegularized2x2Step(gU, gV, hUU, hUV, hVV, maxDu, maxDv, NEWTON_STEP_2D);
          du = NEWTON_STEP_2D[0];
          dv = NEWTON_STEP_2D[1];
        } else {
          du = hUU > 1e-8 ? clamp(-gU / hUU, -maxDu, maxDu) : -gU * (0.05 * uSpan) / Math.max(1, Math.abs(gU));
          dv = hVV > 1e-8 ? clamp(-gV / hVV, -maxDv, maxDv) : -gV * (0.05 * vSpan) / Math.max(1, Math.abs(gV));
        }
      } else {
        du = -gU * (0.05 * uSpan) / Math.max(1, Math.abs(gU));
        dv = -gV * (0.05 * vSpan) / Math.max(1, Math.abs(gV));
      }

      let step = 1.0;
      let accepted = false;
      for (let ls = 0; ls < 10; ls++) {
        const nu = wrapOrClampNurbsU(nurbsFace, u + step * du);
        const nv = perpExtrudedPlane ? v : clamp(v + step * dv, v0, v1);
        evaluatePreparedNurbsD1Into(nurbsFace, nu, nv, KIN_D1_PLANE);
        if (KIN_D1_PLANE[9] * nL[0] + KIN_D1_PLANE[10] * nL[1] + KIN_D1_PLANE[11] * nL[2] > -0.1) {
          step *= 0.5;
          continue;
        }
        const hTry = (KIN_D1_PLANE[0] - oL[0]) * nL[0] + (KIN_D1_PLANE[1] - oL[1]) * nL[1] + (KIN_D1_PLANE[2] - oL[2]) * nL[2];
        if (hTry < hCur && projectsInsidePlaneLoops(KIN_D1_PLANE[0], KIN_D1_PLANE[1], KIN_D1_PLANE[2])) {
          u = nu;
          v = nv;
          hCur = hTry;
          accepted = true;
          break;
        }
        step *= 0.5;
      }
      if (!accepted) {
        evaluatePreparedNurbsD1Into(nurbsFace, u, v, KIN_D1_PLANE);
        break;
      }
      if (Math.abs(step * du) < 1e-12 && Math.abs(step * dv) < 1e-12) break;
    }

    evaluatePreparedNurbsD1Into(nurbsFace, u, v, KIN_D1_PLANE);
    if (KIN_D1_PLANE[9] * nL[0] + KIN_D1_PLANE[10] * nL[1] + KIN_D1_PLANE[11] * nL[2] <= -0.1 && hCur < bestH) {
      bestH = hCur;
      bestPtLocal = [KIN_D1_PLANE[0], KIN_D1_PLANE[1], KIN_D1_PLANE[2]];
      hasBest = true;
      bestU = u;
      bestV = v;
    }
  };

  const warm = getWarmPlaneUv(nurbsFace, plane);
  if (warm) {
    polishPlaneSeed(warm[0], warm[1]);
  }
  if (
    !hasBest
    || (nurbsUParamDistance(nurbsFace, s0U, bestU) > 0.025 * uSpan && s0H - conservativeBound <= bestH)
  ) {
    polishPlaneSeed(s0U, s0V);
  }
  if (Number.isFinite(s1H) && (!hasBest || s1H - conservativeBound <= bestH)) {
    polishPlaneSeed(s1U, s1V);
  }
  if (Number.isFinite(s2H) && (!hasBest || s2H - conservativeBound <= bestH)) {
    polishPlaneSeed(s2U, s2V);
  }

  if (!hasBest || !Number.isFinite(bestH)) return null;
  setWarmPlaneUv(nurbsFace, plane, bestU, bestV);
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
  const [v0, v1] = nurbs.vRange;
  let u = wrapOrClampNurbsU(nurbs, uSeed);
  let v = clamp(vSeed, v0, v1);
  const tx = targetLocal[0], ty = targetLocal[1], tz = targetLocal[2];

  if (nurbs.linearInV) {
    const pv = nurbs.pvConst;
    const pvNorm2 = dot(pv, pv);
    for (let iter = 0; iter < maxIter; iter++) {
      // Exact closed-form v projection along the linear ruling at current u
      if (pvNorm2 > 1e-18) {
        nurbs.evalD0Into(u, v, KIN_D0_PROJ);
        const dv = ((tx - KIN_D0_PROJ[0]) * pv[0] + (ty - KIN_D0_PROJ[1]) * pv[1] + (tz - KIN_D0_PROJ[2]) * pv[2]) / pvNorm2;
        v = clamp(v + dv, v0, v1);
      }
      evaluatePreparedNurbsD1Into(nurbs, u, v, KIN_D1_PROJ);
      const rx = KIN_D1_PROJ[0] - tx, ry = KIN_D1_PROJ[1] - ty, rz = KIN_D1_PROJ[2] - tz;
      const dist2 = rx * rx + ry * ry + rz * rz;
      const pux = KIN_D1_PROJ[3], puy = KIN_D1_PROJ[4], puz = KIN_D1_PROJ[5];
      const gU = rx * pux + ry * puy + rz * puz;
      if (Math.abs(gU) < 1e-11) {
        return {
          u,
          v,
          p: [KIN_D1_PROJ[0], KIN_D1_PROJ[1], KIN_D1_PROJ[2]],
          n: [KIN_D1_PROJ[9], KIN_D1_PROJ[10], KIN_D1_PROJ[11]],
          dist: Math.sqrt(dist2),
        };
      }
      const hUU = pux * pux + puy * puy + puz * puz + 1e-10;
      const du = -gU / hUU;
      let step = 1.0;
      let accepted = false;
      for (let ls = 0; ls < 5; ls++) {
        const nu = wrapOrClampNurbsU(nurbs, u + step * du);
        if (Math.abs(nu - u) < 1e-13) break;
        nurbs.evalD0Into(nu, v, KIN_D0_PROJ);
        const dx = KIN_D0_PROJ[0] - tx, dy = KIN_D0_PROJ[1] - ty, dz = KIN_D0_PROJ[2] - tz;
        const d2Try = dx * dx + dy * dy + dz * dz;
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
      nurbs.evalD0Into(u, v, KIN_D0_PROJ);
      const dv = ((tx - KIN_D0_PROJ[0]) * pv[0] + (ty - KIN_D0_PROJ[1]) * pv[1] + (tz - KIN_D0_PROJ[2]) * pv[2]) / pvNorm2;
      v = clamp(v + dv, v0, v1);
    }
    evaluatePreparedNurbsD1Into(nurbs, u, v, KIN_D1_PROJ);
    const p: Vec3 = [KIN_D1_PROJ[0], KIN_D1_PROJ[1], KIN_D1_PROJ[2]];
    const n: Vec3 = [KIN_D1_PROJ[9], KIN_D1_PROJ[10], KIN_D1_PROJ[11]];
    return { u, v, p, n, dist: Math.hypot(tx - p[0], ty - p[1], tz - p[2]) };
  }

  for (let iter = 0; iter < maxIter; iter++) {
    evaluatePreparedNurbsD1Into(nurbs, u, v, KIN_D1_PROJ);
    const rx = KIN_D1_PROJ[0] - tx, ry = KIN_D1_PROJ[1] - ty, rz = KIN_D1_PROJ[2] - tz;
    const dist2 = rx * rx + ry * ry + rz * rz;
    const pux = KIN_D1_PROJ[3], puy = KIN_D1_PROJ[4], puz = KIN_D1_PROJ[5];
    const pvx = KIN_D1_PROJ[6], pvy = KIN_D1_PROJ[7], pvz = KIN_D1_PROJ[8];
    const gU = rx * pux + ry * puy + rz * puz;
    const gV = rx * pvx + ry * pvy + rz * pvz;
    if (Math.hypot(gU, gV) < 1e-11) break;

    const hUU = pux * pux + puy * puy + puz * puz + 1e-10;
    const hUV = pux * pvx + puy * pvy + puz * pvz;
    const hVV = pvx * pvx + pvy * pvy + pvz * pvz + 1e-10;
    const det = hUU * hVV - hUV * hUV;
    if (Math.abs(det) < 1e-18) break;

    const du = -(hVV * gU - hUV * gV) / det;
    const dv = -(-hUV * gU + hUU * gV) / det;

    let step = 1.0;
    let accepted = false;
    for (let ls = 0; ls < 5; ls++) {
      const nu = wrapOrClampNurbsU(nurbs, u + step * du);
      const nv = clamp(v + step * dv, v0, v1);
      nurbs.evalD0Into(nu, nv, KIN_D0_PROJ);
      const dx = KIN_D0_PROJ[0] - tx, dy = KIN_D0_PROJ[1] - ty, dz = KIN_D0_PROJ[2] - tz;
      const d2Try = dx * dx + dy * dy + dz * dz;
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

  evaluatePreparedNurbsD1Into(nurbs, u, v, KIN_D1_PROJ);
  const p: Vec3 = [KIN_D1_PROJ[0], KIN_D1_PROJ[1], KIN_D1_PROJ[2]];
  const n: Vec3 = [KIN_D1_PROJ[9], KIN_D1_PROJ[10], KIN_D1_PROJ[11]];
  return { u, v, p, n, dist: Math.hypot(tx - p[0], ty - p[1], tz - p[2]) };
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

  const evalSignedAt = (uS: number, vS: number, uDHint: number, vDHint: number) => {
    evaluatePreparedNurbsD1Into(srcFace, uS, vS, KIN_D1_NN);
    const pSrc: Vec3 = [KIN_D1_NN[0], KIN_D1_NN[1], KIN_D1_NN[2]];
    const puSrc: Vec3 = [KIN_D1_NN[3], KIN_D1_NN[4], KIN_D1_NN[5]];
    const pvSrc: Vec3 = [KIN_D1_NN[6], KIN_D1_NN[7], KIN_D1_NN[8]];
    const nSrc: Vec3 = [KIN_D1_NN[9], KIN_D1_NN[10], KIN_D1_NN[11]];
    const pInDst = toDstPoint(pSrc);
    const nInDst = safeUnit(toDstDir(nSrc));
    const puInDst = toDstDir(puSrc);
    const pvInDst = toDstDir(pvSrc);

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

  // 4. NURBS Surface <-> External Cylinder & Bounded Planar Face (ordered by AABB proximity so closest lobe prunes distant patches!)
  const orderedNurbsA = bodyA.nurbs.length > 1
    ? [...bodyA.nurbs].sort((x, y) =>
        worldAabbGapBound(x.localBounds, poseA, bodyB.localBounds, poseB)
        - worldAabbGapBound(y.localBounds, poseA, bodyB.localBounds, poseB))
    : bodyA.nurbs;
  for (const nA of orderedNurbsA) {
    if (canSkipDisjointFacePair(worldAabbGapBound(nA.localBounds, poseA, bodyB.localBounds, poseB))) break;
    for (const cB of bodyB.cylinders) {
      if (cB.outward < 0) continue;
      const gap = worldAabbGapBound(nA.localBounds, poseA, cB.localBounds, poseB);
      if (canSkipDisjointFacePair(gap)) continue;
      record(evalNurbsVsExternalCylinder(nA, poseA, cB, poseB, true, bodyA, currentUpperCutoff()));
    }
    for (const pB of bodyB.planes) {
      const gap = worldAabbGapBound(nA.localBounds, poseA, pB.localBounds, poseB);
      if (canSkipDisjointFacePair(gap)) continue;
      record(evalNurbsVsPlane(nA, poseA, pB, poseB, true, bodyA, bodyB, currentUpperCutoff()));
    }
  }
  const orderedNurbsB = bodyB.nurbs.length > 1
    ? [...bodyB.nurbs].sort((x, y) =>
        worldAabbGapBound(x.localBounds, poseB, bodyA.localBounds, poseA)
        - worldAabbGapBound(y.localBounds, poseB, bodyA.localBounds, poseA))
    : bodyB.nurbs;
  for (const nB of orderedNurbsB) {
    if (canSkipDisjointFacePair(worldAabbGapBound(nB.localBounds, poseB, bodyA.localBounds, poseA))) break;
    for (const cA of bodyA.cylinders) {
      if (cA.outward < 0) continue;
      const gap = worldAabbGapBound(nB.localBounds, poseB, cA.localBounds, poseA);
      if (canSkipDisjointFacePair(gap)) continue;
      record(evalNurbsVsExternalCylinder(nB, poseB, cA, poseA, false, bodyB, currentUpperCutoff()));
    }
    for (const pA of bodyA.planes) {
      const gap = worldAabbGapBound(nB.localBounds, poseB, pA.localBounds, poseA);
      if (canSkipDisjointFacePair(gap)) continue;
      record(evalNurbsVsPlane(nB, poseB, pA, poseA, false, bodyB, bodyA, currentUpperCutoff()));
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

  // 6. General point-in-solid penetration verification (gated by world & local overlap AABB + zero-alloc transform!)
  const bodyAabbGap = worldAabbGapBound(bodyA.localBounds, poseA, bodyB.localBounds, poseB);
  if (!bestPenetrating && bodyAabbGap <= 1e-6) {
    let maxDepth = 0;
    let penPt: Vec3 | null = null;
    let penNormal: Vec3 = [1, 0, 0];

    const MA = poseA.matrix, PA = poseA.position;
    const MB = poseB.matrix, PB = poseB.position;
    const dpxAB = PA[0] - PB[0], dpyAB = PA[1] - PB[1], dpzAB = PA[2] - PB[2];

    // M_{A->B} = MB^T * MA, t_{A->B} = MB^T * (PA - PB)
    const ab0 = MB[0] * MA[0] + MB[3] * MA[3] + MB[6] * MA[6];
    const ab1 = MB[0] * MA[1] + MB[3] * MA[4] + MB[6] * MA[7];
    const ab2 = MB[0] * MA[2] + MB[3] * MA[5] + MB[6] * MA[8];
    const abTx = MB[0] * dpxAB + MB[3] * dpyAB + MB[6] * dpzAB;

    const ab3 = MB[1] * MA[0] + MB[4] * MA[3] + MB[7] * MA[6];
    const ab4 = MB[1] * MA[1] + MB[4] * MA[4] + MB[7] * MA[7];
    const ab5 = MB[1] * MA[2] + MB[4] * MA[5] + MB[7] * MA[8];
    const abTy = MB[1] * dpxAB + MB[4] * dpyAB + MB[7] * dpzAB;

    const ab6 = MB[2] * MA[0] + MB[5] * MA[3] + MB[8] * MA[6];
    const ab7 = MB[2] * MA[1] + MB[5] * MA[4] + MB[8] * MA[7];
    const ab8 = MB[2] * MA[2] + MB[5] * MA[5] + MB[8] * MA[8];
    const abTz = MB[2] * dpxAB + MB[5] * dpyAB + MB[8] * dpzAB;

    // M_{B->A} = (M_{A->B})^T, t_{B->A} = MA^T * (PB - PA)
    const baTx = -(MA[0] * dpxAB + MA[3] * dpyAB + MA[6] * dpzAB);
    const baTy = -(MA[1] * dpxAB + MA[4] * dpyAB + MA[7] * dpzAB);
    const baTz = -(MA[2] * dpxAB + MA[5] * dpyAB + MA[8] * dpzAB);

    // Enclosing box of bodyB mapped into bodyA's local frame (O(1) pre-filter for bodyA.samplePoints)
    const cBx = 0.5 * (bodyB.localBounds.min[0] + bodyB.localBounds.max[0]);
    const cBy = 0.5 * (bodyB.localBounds.min[1] + bodyB.localBounds.max[1]);
    const cBz = 0.5 * (bodyB.localBounds.min[2] + bodyB.localBounds.max[2]);
    const hBx = 0.5 * (bodyB.localBounds.max[0] - bodyB.localBounds.min[0]) + 1e-5;
    const hBy = 0.5 * (bodyB.localBounds.max[1] - bodyB.localBounds.min[1]) + 1e-5;
    const hBz = 0.5 * (bodyB.localBounds.max[2] - bodyB.localBounds.min[2]) + 1e-5;
    const bInACx = ab0 * cBx + ab3 * cBy + ab6 * cBz + baTx;
    const bInACy = ab1 * cBx + ab4 * cBy + ab7 * cBz + baTy;
    const bInACz = ab2 * cBx + ab5 * cBy + ab8 * cBz + baTz;
    const bInAEx = Math.abs(ab0) * hBx + Math.abs(ab3) * hBy + Math.abs(ab6) * hBz;
    const bInAEy = Math.abs(ab1) * hBx + Math.abs(ab4) * hBy + Math.abs(ab7) * hBz;
    const bInAEz = Math.abs(ab2) * hBx + Math.abs(ab5) * hBy + Math.abs(ab8) * hBz;
    const bInAMinX = bInACx - bInAEx, bInAMaxX = bInACx + bInAEx;
    const bInAMinY = bInACy - bInAEy, bInAMaxY = bInACy + bInAEy;
    const bInAMinZ = bInACz - bInAEz, bInAMaxZ = bInACz + bInAEz;

    for (let i = 0; i < bodyA.samplePoints.length; i++) {
      const sA = bodyA.samplePoints[i];
      const sx = sA[0], sy = sA[1], sz = sA[2];
      if (sx < bInAMinX || sx > bInAMaxX || sy < bInAMinY || sy > bInAMaxY || sz < bInAMinZ || sz > bInAMaxZ) {
        continue;
      }
      const lx = ab0 * sx + ab1 * sy + ab2 * sz + abTx;
      const ly = ab3 * sx + ab4 * sy + ab5 * sz + abTy;
      const lz = ab6 * sx + ab7 * sy + ab8 * sz + abTz;
      if (isPointStrictlyInsidePreparedBodyXYZ(bodyB, lx, ly, lz)) {
        const pW = toWorldPoint(poseA, sA);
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

    // Enclosing box of bodyA mapped into bodyB's local frame (O(1) pre-filter for bodyB.samplePoints)
    const cAx = 0.5 * (bodyA.localBounds.min[0] + bodyA.localBounds.max[0]);
    const cAy = 0.5 * (bodyA.localBounds.min[1] + bodyA.localBounds.max[1]);
    const cAz = 0.5 * (bodyA.localBounds.min[2] + bodyA.localBounds.max[2]);
    const hAx = 0.5 * (bodyA.localBounds.max[0] - bodyA.localBounds.min[0]) + 1e-5;
    const hAy = 0.5 * (bodyA.localBounds.max[1] - bodyA.localBounds.min[1]) + 1e-5;
    const hAz = 0.5 * (bodyA.localBounds.max[2] - bodyA.localBounds.min[2]) + 1e-5;
    const aInBCx = ab0 * cAx + ab1 * cAy + ab2 * cAz + abTx;
    const aInBCy = ab3 * cAx + ab4 * cAy + ab5 * cAz + abTy;
    const aInBCz = ab6 * cAx + ab7 * cAy + ab8 * cAz + abTz;
    const aInBEx = Math.abs(ab0) * hAx + Math.abs(ab1) * hAy + Math.abs(ab2) * hAz;
    const aInBEy = Math.abs(ab3) * hAx + Math.abs(ab4) * hAy + Math.abs(ab5) * hAz;
    const aInBEz = Math.abs(ab6) * hAx + Math.abs(ab7) * hAy + Math.abs(ab8) * hAz;
    const aInBMinX = aInBCx - aInBEx, aInBMaxX = aInBCx + aInBEx;
    const aInBMinY = aInBCy - aInBEy, aInBMaxY = aInBCy + aInBEy;
    const aInBMinZ = aInBCz - aInBEz, aInBMaxZ = aInBCz + aInBEz;

    for (let i = 0; i < bodyB.samplePoints.length; i++) {
      const sB = bodyB.samplePoints[i];
      const sx = sB[0], sy = sB[1], sz = sB[2];
      if (sx < aInBMinX || sx > aInBMaxX || sy < aInBMinY || sy > aInBMaxY || sz < aInBMinZ || sz > aInBMaxZ) {
        continue;
      }
      const lx = ab0 * sx + ab3 * sy + ab6 * sz + baTx;
      const ly = ab1 * sx + ab4 * sy + ab7 * sz + baTy;
      const lz = ab2 * sx + ab5 * sy + ab8 * sz + baTz;
      if (isPointStrictlyInsidePreparedBodyXYZ(bodyA, lx, ly, lz)) {
        const pW = toWorldPoint(poseB, sB);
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
