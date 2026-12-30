import { brepMassProperties } from '@barocss/cad';
import type { Vec3 as MutVec3 } from '../internal-types.js';
import { add, dot, scale, sub } from '../math.js';
import {
  assertFiniteNumber,
  assertVec3,
  closestPointOnSegment2D,
  convexHull2D,
  engineeringError,
  normalizePose,
  normalizeVec3,
  planeBasis,
  polygonArea2D,
  transformPoint,
} from './math.js';
import type {
  AssemblyStabilityInput,
  AssemblyStabilityResult,
  BrepStabilityBodyInput,
  StabilityBodyInput,
  StabilityBodySummary,
  StabilityTippingEdge,
  Vec2,
} from './types.js';

function isBrepBody(body: StabilityBodyInput): body is BrepStabilityBodyInput {
  return Object.hasOwn(body, 'brep') && 'brep' in body && body.brep !== undefined;
}

function resolveDensityGPerCm3(body: BrepStabilityBodyInput, label: string): number {
  const hasG = body.densityGPerCm3 !== undefined;
  const hasKg = body.densityKgPerM3 !== undefined;
  if (!hasG && !hasKg) {
    engineeringError('INVALID_CONFIG', `${label} requires densityGPerCm3 or densityKgPerM3`);
  }
  const fromG = hasG ? assertFiniteNumber(body.densityGPerCm3, `${label}.densityGPerCm3`, 1e-9, 1e6) : null;
  const fromKg = hasKg ? assertFiniteNumber(body.densityKgPerM3, `${label}.densityKgPerM3`, 1e-6, 1e9) / 1000 : null;
  if (fromG !== null && fromKg !== null && Math.abs(fromG - fromKg) > 1e-6 * Math.max(fromG, fromKg)) {
    engineeringError('INVALID_CONFIG', `${label} specifies inconsistent densityGPerCm3 and densityKgPerM3`);
  }
  return fromG ?? fromKg!;
}

/**
 * Evaluate static tipping stability of a multi-body CAD assembly on a support plane.
 * Supports explicit mass/CoM bodies as well as `@barocss/cad` B-Rep solids evaluated via `brepMassProperties`.
 */
export function checkAssemblyStability(input: AssemblyStabilityInput): AssemblyStabilityResult {
  if (!input || typeof input !== 'object') {
    engineeringError('INVALID_CONFIG', 'checkAssemblyStability input must be an object');
  }
  if (!Array.isArray(input.bodies) || input.bodies.length === 0) {
    engineeringError('INVALID_CONFIG', 'bodies must be a non-empty array');
  }
  if (!Array.isArray(input.supportPointsMM) || input.supportPointsMM.length === 0) {
    engineeringError('INVALID_CONFIG', 'supportPointsMM must be a non-empty array');
  }

  const minMarginMM = input.minMarginMM !== undefined
    ? assertFiniteNumber(input.minMarginMM, 'minMarginMM', -1e9, 1e9)
    : 0;
  const toleranceMM = input.toleranceMM !== undefined
    ? assertFiniteNumber(input.toleranceMM, 'toleranceMM', 0, 1e6)
    : 1e-6;

  // Resolve bodies and aggregate mass / CoM.
  const bodySummaries: StabilityBodySummary[] = [];
  let totalMassKg = 0;
  let mx = 0, my = 0, mz = 0;

  for (let i = 0; i < input.bodies.length; i++) {
    const body = input.bodies[i];
    const label = `bodies[${i}]`;
    if (!body || typeof body !== 'object' || typeof body.id !== 'string' || body.id.length === 0) {
      engineeringError('INVALID_CONFIG', `${label}.id must be a non-empty string`);
    }
    const pose = normalizePose(body.pose, `${label}.pose`);
    let massKg: number;
    let localComMM: MutVec3;
    let source: 'direct' | 'brep';

    if (isBrepBody(body)) {
      if (!body.brep || typeof body.brep !== 'object') {
        engineeringError('INVALID_CONFIG', `${label}.brep must be a valid B-Rep object`);
      }
      const densityGPerCm3 = resolveDensityGPerCm3(body, label);
      const props = brepMassProperties(body.brep, densityGPerCm3, body.massPropertiesOptions);
      massKg = props.mass / 1000; // MMGS grams -> kg
      if (!(massKg > 0) || !Number.isFinite(massKg)) {
        engineeringError('INVALID_CONFIG', `${label} B-Rep produced non-positive mass`);
      }
      localComMM = assertVec3(
        [props.centroid[0], props.centroid[1], props.centroid[2]],
        `${label}.brep.centroid`,
      );
      source = 'brep';
    } else {
      massKg = assertFiniteNumber(body.massKg, `${label}.massKg`, 1e-12, 1e12);
      localComMM = assertVec3(body.comMM, `${label}.comMM`);
      source = 'direct';
    }

    const worldComMM = transformPoint(pose, localComMM);
    totalMassKg += massKg;
    mx += massKg * worldComMM[0];
    my += massKg * worldComMM[1];
    mz += massKg * worldComMM[2];
    bodySummaries.push({ id: body.id, massKg, comMM: worldComMM, source });
  }

  if (!Number.isFinite(totalMassKg) || !(totalMassKg > 0)) {
    engineeringError('NUMERIC_LIMIT', 'total assembly mass overflowed finite range');
  }
  const centerOfMassMM: MutVec3 = [mx / totalMassKg, my / totalMassKg, mz / totalMassKg];
  if (!Number.isFinite(centerOfMassMM[0]) || !Number.isFinite(centerOfMassMM[1]) || !Number.isFinite(centerOfMassMM[2])) {
    engineeringError('NUMERIC_LIMIT', 'assembly center of mass overflowed finite range');
  }

  // Resolve support plane and gravity direction.
  const hasPlaneNormal = input.supportPlane?.normal !== undefined;
  const hasGravity = input.gravityDirection !== undefined;
  const planeNormal: MutVec3 = hasPlaneNormal
    ? normalizeVec3(assertVec3(input.supportPlane!.normal, 'supportPlane.normal'), 'supportPlane.normal')
    : hasGravity
      ? scale(normalizeVec3(assertVec3(input.gravityDirection, 'gravityDirection'), 'gravityDirection'), -1)
      : [0, 0, 1];
  const gravityDirection: MutVec3 = hasGravity
    ? normalizeVec3(assertVec3(input.gravityDirection, 'gravityDirection'), 'gravityDirection')
    : scale(planeNormal, -1);
  const planeOrigin: MutVec3 = input.supportPlane?.originMM !== undefined
    ? assertVec3(input.supportPlane.originMM, 'supportPlane.originMM')
    : [0, 0, 0];

  const basis = planeBasis(planeNormal);
  const to2D = (point: MutVec3): Vec2 => {
    const rel = sub(point, planeOrigin);
    return [dot(rel, basis.uAxis), dot(rel, basis.vAxis)];
  };
  const to3D = (point2D: Vec2): MutVec3 =>
    add(planeOrigin, add(scale(basis.uAxis, point2D[0]), scale(basis.vAxis, point2D[1])));

  // Project composite CoM along gravity ray onto support plane.
  const gravDotNormal = dot(gravityDirection, basis.normal);
  const supportsAgainstGravity = gravDotNormal < -1e-9;
  let projectedComMM: MutVec3;
  if (supportsAgainstGravity) {
    const t = dot(sub(planeOrigin, centerOfMassMM), basis.normal) / gravDotNormal;
    projectedComMM = add(centerOfMassMM, scale(gravityDirection, t));
  } else {
    const height = dot(sub(centerOfMassMM, planeOrigin), basis.normal);
    projectedComMM = sub(centerOfMassMM, scale(basis.normal, height));
  }
  const projectedCom2D = to2D(projectedComMM);

  // Project support contact points onto support plane and build 2D convex hull.
  const support2DPoints: Vec2[] = input.supportPointsMM.map((pt, idx) =>
    to2D(assertVec3(pt, `supportPointsMM[${idx}]`)),
  );
  const supportPolygon2D = convexHull2D(support2DPoints);
  const supportPolygonMM = supportPolygon2D.map(to3D);
  const supportAreaMM2 = polygonArea2D(supportPolygon2D);

  // Measure hull span and effective altitude (width = 2*area / span) to reject degenerate collinear slivers.
  let hullSpanMM = 0;
  for (let i = 0; i < supportPolygon2D.length; i++) {
    for (let j = i + 1; j < supportPolygon2D.length; j++) {
      const d = Math.hypot(
        supportPolygon2D[j][0] - supportPolygon2D[i][0],
        supportPolygon2D[j][1] - supportPolygon2D[i][1],
      );
      if (d > hullSpanMM) hullSpanMM = d;
    }
  }
  const effectiveSupportWidthMM = hullSpanMM > 1e-12 ? (2 * supportAreaMM2) / hullSpanMM : 0;
  const hasNonDegenerateSupportArea =
    supportPolygon2D.length >= 3 && effectiveSupportWidthMM > Math.max(toleranceMM, hullSpanMM * 1e-11);

  let marginMM: number;
  let tippingDirection: MutVec3;
  let tippingEdge: StabilityTippingEdge | null = null;

  if (supportPolygon2D.length >= 3) {
    const m = supportPolygon2D.length;
    let minInwardDist = Infinity;
    let minInwardEdge = 0;
    let minInwardNormal2D: Vec2 = [1, 0];

    for (let i = 0; i < m; i++) {
      const a = supportPolygon2D[i];
      const b = supportPolygon2D[(i + 1) % m];
      const ex = b[0] - a[0];
      const ey = b[1] - a[1];
      const edgeLen = Math.hypot(ex, ey);
      if (edgeLen <= 1e-12) continue;
      // CCW polygon: inward normal is (-ey, ex) / len.
      const nx = -ey / edgeLen;
      const ny = ex / edgeLen;
      const signedInward = (projectedCom2D[0] - a[0]) * nx + (projectedCom2D[1] - a[1]) * ny;
      if (signedInward < minInwardDist) {
        minInwardDist = signedInward;
        minInwardEdge = i;
        minInwardNormal2D = [nx, ny];
      }
    }

    if (!Number.isFinite(minInwardDist)) {
      minInwardDist = -Infinity;
    }

    if (minInwardDist >= 0) {
      // Strictly inside or on boundary of the support polygon.
      marginMM = minInwardDist;
      const a2 = supportPolygon2D[minInwardEdge];
      const b2 = supportPolygon2D[(minInwardEdge + 1) % m];
      const closest = closestPointOnSegment2D(projectedCom2D, a2, b2);
      // Outward tipping normal is opposite the inward normal.
      const outX = -minInwardNormal2D[0];
      const outY = -minInwardNormal2D[1];
      tippingDirection = normalizeVec3(
        add(scale(basis.uAxis, outX), scale(basis.vAxis, outY)),
        'tippingDirection',
      );
      tippingEdge = {
        edgeIndex: minInwardEdge,
        startMM: supportPolygonMM[minInwardEdge],
        endMM: supportPolygonMM[(minInwardEdge + 1) % m],
        closestPointMM: to3D(closest.point),
      };
    } else {
      // Outside the support polygon: find exact Euclidean closest point on hull boundary.
      let bestDist = Infinity;
      let bestEdge = 0;
      let bestClosest2D: Vec2 = supportPolygon2D[0];

      for (let i = 0; i < m; i++) {
        const a2 = supportPolygon2D[i];
        const b2 = supportPolygon2D[(i + 1) % m];
        const closest = closestPointOnSegment2D(projectedCom2D, a2, b2);
        if (closest.distance < bestDist) {
          bestDist = closest.distance;
          bestEdge = i;
          bestClosest2D = closest.point;
        }
      }

      marginMM = -bestDist;
      const dx = projectedCom2D[0] - bestClosest2D[0];
      const dy = projectedCom2D[1] - bestClosest2D[1];
      const dirLen = Math.hypot(dx, dy);
      if (dirLen > 1e-12) {
        tippingDirection = normalizeVec3(
          add(scale(basis.uAxis, dx / dirLen), scale(basis.vAxis, dy / dirLen)),
          'tippingDirection',
        );
      } else {
        tippingDirection = normalizeVec3(
          add(scale(basis.uAxis, -minInwardNormal2D[0]), scale(basis.vAxis, -minInwardNormal2D[1])),
          'tippingDirection',
        );
      }
      tippingEdge = {
        edgeIndex: bestEdge,
        startMM: supportPolygonMM[bestEdge],
        endMM: supportPolygonMM[(bestEdge + 1) % m],
        closestPointMM: to3D(bestClosest2D),
      };
    }
  } else if (supportPolygon2D.length === 2) {
    const a2 = supportPolygon2D[0];
    const b2 = supportPolygon2D[1];
    const closest = closestPointOnSegment2D(projectedCom2D, a2, b2);
    marginMM = -closest.distance;
    const dx = projectedCom2D[0] - closest.point[0];
    const dy = projectedCom2D[1] - closest.point[1];
    const dirLen = Math.hypot(dx, dy);
    if (dirLen > 1e-12) {
      tippingDirection = normalizeVec3(
        add(scale(basis.uAxis, dx / dirLen), scale(basis.vAxis, dy / dirLen)),
        'tippingDirection',
      );
    } else {
      const ex = b2[0] - a2[0];
      const ey = b2[1] - a2[1];
      const edgeLen = Math.hypot(ex, ey);
      tippingDirection = normalizeVec3(
        add(scale(basis.uAxis, -ey / edgeLen), scale(basis.vAxis, ex / edgeLen)),
        'tippingDirection',
      );
    }
    tippingEdge = {
      edgeIndex: 0,
      startMM: supportPolygonMM[0],
      endMM: supportPolygonMM[1],
      closestPointMM: to3D(closest.point),
    };
  } else {
    const v2 = supportPolygon2D[0];
    const dx = projectedCom2D[0] - v2[0];
    const dy = projectedCom2D[1] - v2[1];
    const d = Math.hypot(dx, dy);
    marginMM = -d;
    tippingDirection = d > 1e-12
      ? normalizeVec3(add(scale(basis.uAxis, dx / d), scale(basis.vAxis, dy / d)), 'tippingDirection')
      : [...basis.uAxis];
    tippingEdge = null;
  }

  if (!supportsAgainstGravity && marginMM > 0) {
    marginMM = -marginMM;
  }

  const inPlaneMarginMM = marginMM;
  // Project support-plane margin perpendicular to gravity vector: restoring lever arm = inPlaneMarginMM * |g . n|
  marginMM = inPlaneMarginMM * Math.abs(gravDotNormal);

  const stable =
    supportsAgainstGravity &&
    hasNonDegenerateSupportArea &&
    marginMM >= minMarginMM - toleranceMM;

  return {
    stable,
    totalMassKg,
    centerOfMassMM,
    projectedComMM,
    projectedCom2D,
    supportPlane: {
      originMM: planeOrigin,
      normal: basis.normal,
      uAxis: basis.uAxis,
      vAxis: basis.vAxis,
    },
    gravityDirection,
    supportPolygonMM,
    supportPolygon2D,
    supportAreaMM2,
    marginMM,
    inPlaneMarginMM,
    tippingDirection,
    tippingEdge,
    bodies: bodySummaries,
  };
}
