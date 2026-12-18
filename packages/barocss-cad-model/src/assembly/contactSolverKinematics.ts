import { evaluateSurface, type Brep } from '@barocss/cad';
import { booleanAnalytic, brepEnclosingBounds, brepMassProperties, transformBrep } from '@barocss/cad/brep';
import { add, dot, len, scale, sub, type Vec3 } from '../engine/vec3';
import type { ContactSetPair } from '../doc/types';
import type { SolvedBodyPose } from './mechanismSolver';
import { type ContactPose, type ContactPairEvaluation, toWorldPoint, toWorldDir, toLocalPoint, toLocalDir, safeUnit, clamp, type PreparedPlaneFace, type PreparedCylinderFace, type PreparedNurbsFace, type PreparedContactBody, evaluateNurbsPointAndNormal } from './contactSolverGeometry';
import { pointInFaceLoops2D, closestPointsSegments3D, closestPointOnSegment3D, closestPointOnWorldPlaneFace, isPointStrictlyInsidePreparedBody, type RawContactCandidate, evalCylinderVsCylinder } from './contactSolverPairs';

function evalExternalCylinderVsPlane(
  cyl: PreparedCylinderFace,
  cylPose: ContactPose,
  plane: PreparedPlaneFace,
  planePose: ContactPose,
  cylIsA: boolean,
  planeBody: PreparedContactBody,
): RawContactCandidate | null {
  if (cyl.outward < 0) return null;

  const p0 = toWorldPoint(cylPose, add(cyl.center, scale(cyl.axis, cyl.vMin)));
  const p1 = toWorldPoint(cylPose, add(cyl.center, scale(cyl.axis, cyl.vMax)));
  const axisW = safeUnit(toWorldDir(cylPose, cyl.axis));
  const oW = toWorldPoint(planePose, plane.origin);
  const nW = safeUnit(toWorldDir(planePose, plane.normal));
  const e1W = safeUnit(toWorldDir(planePose, plane.e1));
  const e2W = safeUnit(toWorldDir(planePose, plane.e2));

  const sinAxisPlane = Math.sqrt(Math.max(0, 1 - Math.min(1, dot(axisW, nW) ** 2)));

  // 1. Check cylinder axis segment against the bounded planar face interior (exact when axis || plane)
  const d0 = dot(sub(p0, oW), nW);
  const d1 = dot(sub(p1, oW), nW);
  const cylParallelToPlane = Math.abs(dot(axisW, nW)) < 1e-6;

  let bestGap = Infinity;
  let bestContactPt: Vec3 = p0;
  let bestNormalAtoB: Vec3 = cylIsA ? scale(nW, -1) : nW;
  let bestPenetrating = false;

  if (cylParallelToPlane) {
    // Axis is parallel to plane: every point on axis segment has identical signed height d0 above plane.
    // Check midpoint + endpoints + clipped projections onto the 2D face region.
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

    // Also check if any face boundary edge intersects the 2D projected axis segment.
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
      // Only treat the outward side (or slight penetration from outward side) as active face contact;
      // deep negative d0 means cylinder is behind the opposite side of the solid.
      if (d0 >= -cyl.radius - 1e-4) {
        const gap = d0 - radialReach;
        const contactPtOnCyl = sub(bestInsideP, scale(nW, radialReach));
        const contactPtLocalPlane = toLocalPoint(planePose, contactPtOnCyl);
        const penetratesPlaneBody = gap < -1e-9 && (d0 >= 0 || isPointStrictlyInsidePreparedBody(planeBody, contactPtLocalPlane));
        if (gap >= -1e-9 || penetratesPlaneBody) {
          bestGap = gap;
          bestContactPt = contactPtOnCyl;
          bestNormalAtoB = cylIsA ? scale(nW, -1) : nW;
          bestPenetrating = penetratesPlaneBody;
        }
      }
    }
  } else {
    // Non-parallel axis: check endpoints & plane intersection point on the axis segment
    const candidates: Vec3[] = [p0, p1];
    if (d0 * d1 <= 0 && Math.abs(d1 - d0) > 1e-12) {
      const tCross = clamp(-d0 / (d1 - d0), 0, 1);
      candidates.push(add(p0, scale(sub(p1, p0), tCross)));
    }
    const radialReach = cyl.radius * sinAxisPlane;
    for (const pt of candidates) {
      const rel = sub(pt, oW);
      const sd = dot(rel, nW);
      if (sd < -radialReach - 1e-4) continue;
      if (!pointInFaceLoops2D(plane.loops, dot(rel, e1W), dot(rel, e2W))) continue;
      const gap = sd - radialReach;
      if (gap < bestGap) {
        bestGap = gap;
        bestContactPt = sub(pt, scale(nW, radialReach));
        bestNormalAtoB = cylIsA ? scale(nW, -1) : nW;
        bestPenetrating = gap < -1e-9 && sd >= -1e-6;
      }
    }
  }

  // 2. Check cylinder axis segment against all exact analytic boundary edges (lines & circular arcs) of the planar face
  for (const edge of plane.analyticEdges) {
    if (edge.kind === 'line') {
      const aw = toWorldPoint(planePose, edge.a);
      const bw = toWorldPoint(planePose, edge.b);
      const seg = closestPointsSegments3D(p0, p1, aw, bw);
      const diff = sub(seg.q, seg.p);
      const axialComp = dot(diff, axisW);
      const radVec = sub(diff, scale(axisW, axialComp));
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
        bestContactPt = seg.q;
        bestNormalAtoB = cylIsA ? normalCylToPlane : scale(normalCylToPlane, -1);
        bestPenetrating = gap < -1e-9;
      }
    } else {
      // Exact analytic circular arc boundary edge (zero chord sagitta!)
      const cArcW = toWorldPoint(planePose, edge.center);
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
        bestContactPt = qArc;
        bestNormalAtoB = cylIsA ? normalCylToPlane : scale(normalCylToPlane, -1);
        bestPenetrating = gap < -1e-9;
      }
    }
  }

  if (!Number.isFinite(bestGap)) return null;
  return {
    signedClearanceMm: bestGap,
    penetrating: bestPenetrating,
    contactPoint: bestContactPt,
    contactNormal: safeUnit(bestNormalAtoB),
    method: 'analytic-cyl-plane',
  };
}

function evalPlaneVsPlane(
  pA: PreparedPlaneFace,
  poseA: ContactPose,
  pB: PreparedPlaneFace,
  poseB: ContactPose,
): RawContactCandidate | null {
  let bestDist = Infinity;
  let bestPtA: Vec3 = toWorldPoint(poseA, pA.origin);
  let bestPtB: Vec3 = toWorldPoint(poseB, pB.origin);
  let bestNormal: Vec3 = safeUnit(toWorldDir(poseA, pA.normal));

  // Vertices of A to bounded face B
  for (const vA of pA.vertices3) {
    const vw = toWorldPoint(poseA, vA);
    const c = closestPointOnWorldPlaneFace(vw, pB, poseB);
    if (c.dist < bestDist) {
      bestDist = c.dist;
      bestPtA = vw;
      bestPtB = c.q;
      const diff = sub(c.q, vw);
      bestNormal = len(diff) > 1e-10 ? safeUnit(diff) : scale(c.worldNormal, -1);
    }
  }
  // Vertices of B to bounded face A
  for (const vB of pB.vertices3) {
    const vw = toWorldPoint(poseB, vB);
    const c = closestPointOnWorldPlaneFace(vw, pA, poseA);
    if (c.dist < bestDist) {
      bestDist = c.dist;
      bestPtA = c.q;
      bestPtB = vw;
      const diff = sub(vw, c.q);
      bestNormal = len(diff) > 1e-10 ? safeUnit(diff) : c.worldNormal;
    }
  }
  // Edge-edge distances
  for (const [a0, a1] of pA.edges3) {
    const wa0 = toWorldPoint(poseA, a0);
    const wa1 = toWorldPoint(poseA, a1);
    for (const [b0, b1] of pB.edges3) {
      const wb0 = toWorldPoint(poseB, b0);
      const wb1 = toWorldPoint(poseB, b1);
      const seg = closestPointsSegments3D(wa0, wa1, wb0, wb1);
      if (seg.dist < bestDist) {
        bestDist = seg.dist;
        bestPtA = seg.p;
        bestPtB = seg.q;
        const diff = sub(seg.q, seg.p);
        bestNormal = len(diff) > 1e-10 ? safeUnit(diff) : bestNormal;
      }
    }
  }

  if (!Number.isFinite(bestDist)) return null;
  return {
    signedClearanceMm: bestDist,
    penetrating: false,
    contactPoint: scale(add(bestPtA, bestPtB), 0.5),
    contactNormal: safeUnit(bestNormal),
    method: 'analytic-plane-plane',
  };
}

/**
 * Exact Newton-Raphson closest-point projection from a finite cylinder axis onto a NURBS surface
 * (e.g. smooth NURBS cam wall against a roller follower). Runs directly on `evaluateSurface(S, u, v)`.
 */
function evalNurbsVsExternalCylinder(
  nurbsFace: PreparedNurbsFace,
  nurbsPose: ContactPose,
  cyl: PreparedCylinderFace,
  cylPose: ContactPose,
  nurbsIsA: boolean,
): RawContactCandidate | null {
  if (cyl.outward < 0) return null;

  // Transform cylinder axis into the NURBS body's local coordinates once so all surface evaluations are local.
  const cylP0W = toWorldPoint(cylPose, add(cyl.center, scale(cyl.axis, cyl.vMin)));
  const cylP1W = toWorldPoint(cylPose, add(cyl.center, scale(cyl.axis, cyl.vMax)));
  const p0L = toLocalPoint(nurbsPose, cylP0W);
  const p1L = toLocalPoint(nurbsPose, cylP1W);
  const segDir = sub(p1L, p0L);
  const segLen2 = dot(segDir, segDir);

  const projectToAxisSegment = (pt: Vec3): Vec3 => {
    if (segLen2 <= 1e-18) return p0L;
    const t = clamp(dot(sub(pt, p0L), segDir) / segLen2, 0, 1);
    return add(p0L, scale(segDir, t));
  };

  // Multi-start coarse seeding on the NURBS UV grid: pick top 4 distinct candidate seeds.
  const scored = nurbsFace.samples.map((s) => {
    const q = projectToAxisSegment(s.p);
    const diff = sub(q, s.p);
    const d = len(diff);
    const signedD = dot(diff, s.n);
    // Favor smallest Euclidean distance to the axis segment (and penalize opposite-side points less if penetrating)
    return { sample: s, dist: d, signedD };
  });
  scored.sort((a, b) => a.dist - b.dist);
  const seeds = scored.slice(0, 6);

  const [u0, u1] = nurbsFace.uRange;
  const [v0, v1] = nurbsFace.vRange;
  let bestSignedGap = Infinity;
  let bestPtLocal: Vec3 = seeds[0]?.sample.p ?? [0, 0, 0];
  let bestNormLocal: Vec3 = seeds[0]?.sample.n ?? [0, 1, 0];

  for (const seed of seeds) {
    let u = seed.sample.u;
    let v = seed.sample.v;
    let prevDist2 = Infinity;

    for (let iter = 0; iter < 24; iter++) {
      const ev = evaluateNurbsPointAndNormal(nurbsFace.surface, nurbsFace.sign, u, v, nurbsFace.uRange, nurbsFace.vRange);
      const q = projectToAxisSegment(ev.p);
      const r = sub(ev.p, q);
      const dist2 = dot(r, r);

      // Gauss-Newton step on f(u,v) = 0.5 * ||S(u,v) - q||^2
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

      // Backtracking line search to guarantee monotone descent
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
    const q = projectToAxisSegment(ev.p);
    const diff = sub(q, ev.p);
    const eucDist = len(diff);
    // Outward normal sign determines whether roller axis is outside (+) or inside (-) the cam wall.
    const dotN = dot(diff, ev.n);
    const signedAxisDist = dotN >= 0 ? eucDist : -eucDist;
    const signedGap = signedAxisDist - cyl.radius;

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
 * and a bounded planar face (e.g. flat-faced follower).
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

  // Plane normal and origin in NURBS body's local frame
  const oL = toLocalPoint(nurbsPose, oW);
  const nL = safeUnit(toLocalDir(nurbsPose, nW));

  // We want the point S(u,v) on the NURBS surface that minimizes signed height h(u,v) = (S(u,v) - oL) · nL
  // (i.e. reaches furthest along -nL toward/into the flat-faced follower whose outward normal points toward the cam).
  // Filter to seeds whose normal opposes plane normal (dot(n_s, n_p) < 0.2) and project near the face.
  const candidates: { readonly u: number; readonly v: number; readonly h: number }[] = [];
  for (const s of nurbsFace.samples) {
    if (dot(s.n, nL) > 0.2) continue;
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

      // Estimate second derivatives of h(u, v) along u and v for damped 1D/2D Newton descent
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
        if (dot(evTry.n, nL) > 0.2) {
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
    if (dot(evFinal.n, nL) <= 0.2 && hCur < bestH) {
      bestH = hCur;
      bestPtLocal = evFinal.p;
      hasBest = true;
    }
  }

  if (!hasBest || !Number.isFinite(bestH)) return null;
  const contactPtW = toWorldPoint(nurbsPose, bestPtLocal);
  if (bestH < -1e-9) {
    // Reject non-facing planes on the far side of the solid (where NURBS lies behind the plane
    // without touching or overlapping the plane solid at all), and reject orthogonal/far-side faces
    // of `planeBody` when `contactPtW` entered through a strictly closer boundary face of `planeBody`.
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

  let bestPositive: RawContactCandidate | null = null;
  let bestPenetrating: RawContactCandidate | null = null;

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

  // 1. Cylinder <-> Cylinder (exact parallel/skew external & internal bore/slot walls)
  for (const cA of bodyA.cylinders) {
    for (const cB of bodyB.cylinders) {
      record(evalCylinderVsCylinder(cA, poseA, cB, poseB));
    }
  }

  // 2. External Cylinder <-> Bounded Planar Face (exact arm-stop-pin, flat-follower-eccentric-cam, pin-slot walls)
  for (const cA of bodyA.cylinders) {
    for (const pB of bodyB.planes) {
      record(evalExternalCylinderVsPlane(cA, poseA, pB, poseB, true, bodyB));
    }
  }
  for (const cB of bodyB.cylinders) {
    for (const pA of bodyA.planes) {
      record(evalExternalCylinderVsPlane(cB, poseB, pA, poseA, false, bodyA));
    }
  }

  // 3. NURBS Surface <-> External Cylinder & Bounded Planar Face (smooth NURBS cams!)
  for (const nA of bodyA.nurbs) {
    for (const cB of bodyB.cylinders) {
      record(evalNurbsVsExternalCylinder(nA, poseA, cB, poseB, true));
    }
    for (const pB of bodyB.planes) {
      record(evalNurbsVsPlane(nA, poseA, pB, poseB, true, bodyA, bodyB));
    }
  }
  for (const nB of bodyB.nurbs) {
    for (const cA of bodyA.cylinders) {
      record(evalNurbsVsExternalCylinder(nB, poseB, cA, poseA, false));
    }
    for (const pA of bodyA.planes) {
      record(evalNurbsVsPlane(nB, poseB, pA, poseA, false, bodyB, bodyA));
    }
  }

  // 4. Bounded Planar Face <-> Bounded Planar Face (polyhedral stops, stepped blocks, ratchets)
  for (const pA of bodyA.planes) {
    for (const pB of bodyB.planes) {
      record(evalPlaneVsPlane(pA, poseA, pB, poseB));
    }
  }

  // 5. General point-in-solid penetration verification (catches planar-vs-planar or corner penetration!)
  if (!bestPenetrating) {
    let maxDepth = 0;
    let penPt: Vec3 | null = null;
    let penNormal: Vec3 = [1, 0, 0];

    for (const sA of bodyA.samplePoints) {
      const pW = toWorldPoint(poseA, sA);
      const pInB = toLocalPoint(poseB, pW);
      if (isPointStrictlyInsidePreparedBody(bodyB, pInB)) {
        // Estimate signed depth to closest planar/cylindrical face of B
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
    // Disjoint / tangent non-overlapping solids cause empty-intersection refusal -> volume 0.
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
