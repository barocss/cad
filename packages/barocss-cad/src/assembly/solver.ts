// Deterministic SE(3) Assembly Constraint Solver (`solveAssembly`) with analytic BFS kinematic-chain
// seeding, damped SE(3) Levenberg-Marquardt closure, kinematic drives & limits, and exact residual reporting.
import { brepEnclosingBounds } from '../brep/brep-enclosing-bounds.js';
import { transformBrep } from '../brep/brep-transform.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import {
  definePartAnchor,
  deriveBboxAnchor,
  deriveFaceAnchor,
  placeByAnchor,
  transformPartAnchor,
  type AnchoredPart,
  type AnchorMateOrientation,
  type PartAnchor3D,
  type SolvedAnchoredAssembly,
  type SolvedAnchoredInstance,
} from '../analysis/assembly-anchors.js';
import {
  rotateVecByQuat,
  solveAssemblyMates3D,
  transformDirByPose,
  transformPointByPose,
  type AssemblyBody3D,
  type AssemblyMate3D,
  type AssemblySolveResult3D,
  type Quat4,
  type RigidPose3D,
  type SolvedAssemblyBody3D,
} from '../document/assembly-mate-solver.js';
import { CadAssemblyDiagnosticCode, CadAssemblyError } from '../document/cad-assembly.js';
import type { Point } from '../types.js';
import {
  composePoses,
  flattenAssembly,
  mat3ToQuat,
  multiplyQuat,
  poseToMatrix4Tuple,
  quatToMat3,
  type FlattenedAssemblyLeaf,
} from './builder.js';
import type {
  AssemblyLike,
  AssemblyLimitViolation,
  AssemblyMate,
  AssemblyMateTarget,
  AssemblySolveOptions,
  AssemblySolveResult,
  Matrix4,
  ResolvedAssemblyBody,
} from './types.js';
import {
  evaluateCamLiftMm,
  kmc_isCouplerOnlyMate,
  kmc_resolveScrewLeadMm,
  propagateKinematicCouplers,
} from './mechanical-couplers.js';

const DEG2RAD = Math.PI / 180;
const FALLBACK_X: Point = Object.freeze([1, 0, 0]) as Point;
const FALLBACK_Y: Point = Object.freeze([0, 1, 0]) as Point;
const IDENTITY_QUAT4: Quat4 = Object.freeze([0, 0, 0, 1] as const);

function invertRigidPose(pose: RigidPose3D): RigidPose3D {
  const qInv: Quat4 = [-pose.rotation[0], -pose.rotation[1], -pose.rotation[2], pose.rotation[3]];
  const negPos: Point = [-pose.position[0], -pose.position[1], -pose.position[2]];
  return {
    position: rotateVecByQuat(qInv, negPos),
    rotation: qInv,
  };
}

function axisAngleToQuat(axis: Point, angleRad: number): Quat4 {
  const l = len(axis);
  if (!(l > 1e-12) || Math.abs(angleRad) <= 1e-15) return IDENTITY_QUAT4;
  const half = 0.5 * angleRad;
  const s = Math.sin(half) / l;
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(half)];
}

function rotatePoseAroundWorldPoint(pose: RigidPose3D, pivot: Point, deltaRot: Quat4): RigidPose3D {
  const rel = sub(pose.position, pivot);
  const rotRel = rotateVecByQuat(deltaRot, rel);
  return {
    position: add(pivot, rotRel),
    rotation: multiplyQuat(deltaRot, pose.rotation),
  };
}

function evaluateWaypointStation(
  waypoints: readonly (readonly [number, number, number])[],
  uMm: number,
  upAxis: Point,
): { readonly point: Point; readonly tangent: Point; readonly normal: Point } {
  const segLens: number[] = [];
  let total = 0;
  for (let i = 0; i < waypoints.length - 1; i++) {
    const p0 = waypoints[i] as Point;
    const p1 = waypoints[i + 1] as Point;
    const d = len(sub(p1, p0));
    segLens.push(d);
    total += d;
  }
  if (!(total > 1e-12)) {
    const p0 = waypoints[0] as Point;
    const n = unit(upAxis);
    const tFallback: Point = Math.abs(n[0]) < 0.9 ? unit(sub([1, 0, 0], scale(n, n[0]))) : unit(sub([0, 1, 0], scale(n, n[1])));
    return { point: [p0[0], p0[1], p0[2]], tangent: tFallback, normal: n };
  }
  const clamped = Math.max(0, Math.min(total, uMm));
  let acc = 0;
  let segIdx = segLens.length - 1;
  let localT = 1;
  for (let i = 0; i < segLens.length; i++) {
    const sl = segLens[i];
    if (clamped <= acc + sl || i === segLens.length - 1) {
      segIdx = i;
      localT = sl > 1e-12 ? Math.max(0, Math.min(1, (clamped - acc) / sl)) : 0;
      break;
    }
    acc += sl;
  }
  const a = waypoints[segIdx] as Point;
  const b = waypoints[segIdx + 1] as Point;
  const point: Point = [
    a[0] + (b[0] - a[0]) * localT,
    a[1] + (b[1] - a[1]) * localT,
    a[2] + (b[2] - a[2]) * localT,
  ];
  const rawTan = sub(b, a);
  const tangent: Point = len(rawTan) > 1e-12 ? unit(rawTan) : [1, 0, 0];
  let nProj = sub(upAxis, scale(tangent, dot(upAxis, tangent)));
  if (!(len(nProj) > 1e-9)) {
    const fb: Point = Math.abs(tangent[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
    nProj = sub(fb, scale(tangent, dot(fb, tangent)));
  }
  return { point, tangent, normal: unit(nProj) };
}

function resolvePartId(
  rawPartId: string,
  leafMap: ReadonlyMap<string, FlattenedAssemblyLeaf>,
  subRep: ReadonlyMap<string, string>,
  occurrenceAliases: ReadonlyMap<string, string>,
  mateId: string,
): string {
  if (leafMap.has(rawPartId)) return rawPartId;
  const rep = subRep.get(rawPartId);
  if (rep && leafMap.has(rep)) return rep;
  const aliased = occurrenceAliases.get(rawPartId.trim());
  if (aliased && leafMap.has(aliased)) return aliased;
  throw new CadAssemblyError(
    CadAssemblyDiagnosticCode.REFERENCE,
    `mate "${mateId}" references unknown part or subassembly "${rawPartId}"`,
  );
}

function resolveTargetAnchor(
  target: AssemblyMateTarget,
  leaf: FlattenedAssemblyLeaf,
  fallbackName: string,
): PartAnchor3D {
  if ('anchor' in target) {
    const found = Object.prototype.hasOwnProperty.call(leaf.anchors, target.anchor)
      ? leaf.anchors[target.anchor]
      : undefined;
    if (!found) {
      throw new CadAssemblyError(
        CadAssemblyDiagnosticCode.REFERENCE,
        `part "${leaf.id}" has no named anchor "${target.anchor}"`,
      );
    }
    return found;
  }
  if ('face' in target) {
    return deriveFaceAnchor(leaf.brep, target.face, fallbackName, {
      flipNormal: target.flipNormal,
      offset: target.offsetMm,
      axialPosition: target.axialPosition,
    });
  }
  if ('side' in target) {
    const base = deriveBboxAnchor(leaf.brep, target.side, fallbackName);
    const flip = target.flipNormal ? -1 : 1;
    const zAxis: Point = [base.zAxis[0] * flip, base.zAxis[1] * flip, base.zAxis[2] * flip];
    const off = target.offsetMm ?? 0;
    const origin: Point = off !== 0 ? add(base.origin, scale(zAxis, off)) : base.origin;
    return definePartAnchor({ name: fallbackName, origin, zAxis, xAxis: base.xAxis, kind: 'bbox-face' });
  }
  return definePartAnchor({
    name: fallbackName,
    origin: target.origin,
    zAxis: target.axis,
    xAxis: target.xAxis,
    kind: 'explicit',
  });
}

function kmc_buildMidplaneAnchor(
  a0: PartAnchor3D,
  a1: PartAnchor3D,
  name: string,
  offsetMm: number,
  mode: 'centered' | 'dimension' | 'percent',
  percent: number,
): PartAnchor3D {
  const mid: Point = [
    0.5 * (a0.origin[0] + a1.origin[0]),
    0.5 * (a0.origin[1] + a1.origin[1]),
    0.5 * (a0.origin[2] + a1.origin[2]),
  ];
  const span = sub(a1.origin, a0.origin);
  const spanLen = len(span);
  const zAxis: Point = spanLen > 1e-12 ? scale(span, 1 / spanLen) : unit(a0.zAxis);
  const shift = mode === 'percent' ? (percent - 0.5) * spanLen + offsetMm : offsetMm;
  const origin = shift !== 0 ? add(mid, scale(zAxis, shift)) : mid;
  return definePartAnchor({ name, origin, zAxis, kind: 'explicit' });
}

/** Exact relative rigid pose placing frame `b` onto frame `a` with orientation, axial offset, spin, and lateral offset. */
function relativePoseFromFrames(
  a: PartAnchor3D,
  b: PartAnchor3D,
  orientation: AnchorMateOrientation,
  offsetMm: number,
  spinDeg: number,
  lateralOffsetMm: readonly [number, number],
): RigidPose3D {
  const rad = spinDeg * DEG2RAD;
  const c = Math.cos(rad), s = Math.sin(rad);
  // Target frame on A after spin around A.z
  const aXSpin: Point = add(scale(a.xAxis, c), scale(a.yAxis, s));
  const aYSpin: Point = add(scale(a.xAxis, -s), scale(a.yAxis, c));
  const targetZ: Point = orientation === 'aligned' ? a.zAxis : scale(a.zAxis, -1);
  const targetX: Point = aXSpin;
  const targetY: Point = orientation === 'aligned' ? aYSpin : scale(aYSpin, -1);

  // R = [targetX targetY targetZ] * [b.x b.y b.z]^T
  const r00 = targetX[0] * b.xAxis[0] + targetY[0] * b.yAxis[0] + targetZ[0] * b.zAxis[0];
  const r01 = targetX[0] * b.xAxis[1] + targetY[0] * b.yAxis[1] + targetZ[0] * b.zAxis[1];
  const r02 = targetX[0] * b.xAxis[2] + targetY[0] * b.yAxis[2] + targetZ[0] * b.zAxis[2];
  const r10 = targetX[1] * b.xAxis[0] + targetY[1] * b.yAxis[0] + targetZ[1] * b.zAxis[0];
  const r11 = targetX[1] * b.xAxis[1] + targetY[1] * b.yAxis[1] + targetZ[1] * b.zAxis[1];
  const r12 = targetX[1] * b.xAxis[2] + targetY[1] * b.yAxis[2] + targetZ[1] * b.zAxis[2];
  const r20 = targetX[2] * b.xAxis[0] + targetY[2] * b.yAxis[0] + targetZ[2] * b.zAxis[0];
  const r21 = targetX[2] * b.xAxis[1] + targetY[2] * b.yAxis[1] + targetZ[2] * b.zAxis[1];
  const r22 = targetX[2] * b.xAxis[2] + targetY[2] * b.yAxis[2] + targetZ[2] * b.zAxis[2];
  const rotation: Quat4 = mat3ToQuat(r00, r01, r02, r10, r11, r12, r20, r21, r22);

  const desiredOriginB = add(
    add(a.origin, scale(a.zAxis, offsetMm)),
    add(scale(a.xAxis, lateralOffsetMm[0]), scale(a.yAxis, lateralOffsetMm[1])),
  );
  const rotatedBOrigin = rotateVecByQuat(rotation, b.origin);
  return {
    position: sub(desiredOriginB, rotatedBOrigin),
    rotation,
  };
}

interface CompiledMate {
  readonly spec: AssemblyMate;
  readonly bodyA: string;
  readonly bodyB: string;
  readonly anchorA: PartAnchor3D;
  readonly anchorB: PartAnchor3D;
  readonly solverMates: readonly AssemblyMate3D[];
  readonly seedOrientation: AnchorMateOrientation;
  readonly seedOffsetMm: number;
  readonly seedSpinDeg: number;
  readonly seedLateralMm: readonly [number, number];
  readonly preserveRelativePose?: RigidPose3D;
}

function compileMate(
  mate: AssemblyMate,
  bodyA: string,
  bodyB: string,
  leafA: FlattenedAssemblyLeaf,
  leafB: FlattenedAssemblyLeaf,
  anchorA: PartAnchor3D,
  anchorB: PartAnchor3D,
  drives: Readonly<Record<string, number>>,
  clampLimits: boolean,
  limitViolations: AssemblyLimitViolation[],
): CompiledMate {
  const driveVal = Object.prototype.hasOwnProperty.call(drives, mate.id) ? drives[mate.id] : undefined;

  switch (mate.kind) {
    case 'rigid':
    case 'fastened':
    case 'lock': {
      const orientation: AnchorMateOrientation = mate.orientation ?? 'opposed';
      const offsetMm = mate.offsetMm ?? 0;
      const spinDeg = mate.spinDeg ?? 0;
      const lateralMm: readonly [number, number] = mate.lateralOffsetMm ?? [0, 0];
      const keepCurrent = mate.kind === 'lock' && mate.preserveCurrentRelativePose === true;
      const rel = keepCurrent
        ? composePoses(invertRigidPose(leafA.initialPose), leafB.initialPose)
        : relativePoseFromFrames(anchorA, anchorB, orientation, offsetMm, spinDeg, lateralMm);
      return {
        spec: mate,
        bodyA,
        bodyB,
        anchorA,
        anchorB,
        solverMates: [{
          id: mate.id,
          kind: 'fixed-transform',
          bodyA,
          bodyB,
          relativePosition: rel.position,
          relativeRotation: rel.rotation,
        }],
        seedOrientation: orientation,
        seedOffsetMm: offsetMm,
        seedSpinDeg: spinDeg,
        seedLateralMm: lateralMm,
        ...(keepCurrent ? { preserveRelativePose: rel } : {}),
      };
    }

    case 'angle': {
      const rawDeg = driveVal ?? mate.angleDeg;
      if (!Number.isFinite(rawDeg)) {
        throw new CadAssemblyError(CadAssemblyDiagnosticCode.INPUT, `angle mate "${mate.id}" angleDeg must be finite`);
      }
      const alpha = Math.max(0, Math.min(Math.PI, Math.abs(rawDeg) * DEG2RAD));
      const solverMates: AssemblyMate3D[] = alpha <= 1e-7
        ? [{ id: mate.id, kind: 'parallel', bodyA, axisA: anchorA.zAxis, bodyB, axisB: anchorB.zAxis, orientation: 'aligned' }]
        : Math.PI - alpha <= 1e-7
          ? [{ id: mate.id, kind: 'parallel', bodyA, axisA: anchorA.zAxis, bodyB, axisB: anchorB.zAxis, orientation: 'anti-aligned' }]
          : [{ id: mate.id, kind: 'angle', bodyA, axisA: anchorA.zAxis, bodyB, axisB: anchorB.zAxis, value: alpha }];
      return {
        spec: mate,
        bodyA,
        bodyB,
        anchorA,
        anchorB,
        solverMates,
        seedOrientation: alpha > 0.5 * Math.PI ? 'opposed' : 'aligned',
        seedOffsetMm: 0,
        seedSpinDeg: alpha * (180 / Math.PI),
        seedLateralMm: [0, 0],
      };
    }

    case 'tangent': {
      const orientation: AnchorMateOrientation = mate.orientation ?? 'opposed';
      const off = driveVal ?? mate.offsetMm ?? 0;
      const inside = mate.inside === true;
      const isSphereA = anchorA.kind === 'face-spherical';
      const isSphereB = anchorB.kind === 'face-spherical';
      const isCylA = anchorA.kind === 'face-cylindrical' || (!isSphereA && mate.radiusAMm !== undefined && mate.radiusAMm > 0);
      const isCylB = anchorB.kind === 'face-cylindrical' || (!isSphereB && mate.radiusBMm !== undefined && mate.radiusBMm > 0);
      const rA = mate.radiusAMm ?? anchorA.radius ?? 0;
      const rB = mate.radiusBMm ?? anchorB.radius ?? 0;

      if (isSphereA && isSphereB && (rA > 0 || rB > 0)) {
        const sep = Math.max(0, (inside ? Math.abs(rA - rB) : rA + rB) + off);
        return {
          spec: mate,
          bodyA,
          bodyB,
          anchorA,
          anchorB,
          solverMates: [{
            id: mate.id,
            kind: 'distance',
            bodyA,
            pointA: anchorA.origin,
            bodyB,
            pointB: anchorB.origin,
            value: sep,
          }],
          seedOrientation: orientation,
          seedOffsetMm: sep,
          seedSpinDeg: 0,
          seedLateralMm: [0, 0],
        };
      }
      if (!isSphereA && !isCylA && isSphereB && rB > 0) {
        const planeOff = (inside ? -rB : rB) + off;
        return {
          spec: mate,
          bodyA,
          bodyB,
          anchorA,
          anchorB,
          solverMates: [{
            id: mate.id,
            kind: 'point-on-plane',
            bodyA,
            pointA: anchorA.origin,
            normalA: anchorA.zAxis,
            bodyB,
            pointB: anchorB.origin,
            offset: planeOff,
          }],
          seedOrientation: orientation,
          seedOffsetMm: planeOff,
          seedSpinDeg: 0,
          seedLateralMm: [0, 0],
        };
      }
      if (isSphereA && rA > 0 && !isSphereB && !isCylB) {
        const planeOff = (inside ? -rA : rA) + off;
        return {
          spec: mate,
          bodyA,
          bodyB,
          anchorA,
          anchorB,
          solverMates: [{
            id: mate.id,
            kind: 'point-on-plane',
            bodyA: bodyB,
            pointA: anchorB.origin,
            normalA: anchorB.zAxis,
            bodyB: bodyA,
            pointB: anchorA.origin,
            offset: planeOff,
          }],
          seedOrientation: orientation,
          seedOffsetMm: planeOff,
          seedSpinDeg: 0,
          seedLateralMm: [0, 0],
        };
      }
      if (!isSphereA && !isCylA && isCylB && rB > 0) {
        const planeOff = (inside ? -rB : rB) + off;
        return {
          spec: mate,
          bodyA,
          bodyB,
          anchorA,
          anchorB,
          solverMates: [
            {
              id: `${mate.id}:plane`,
              kind: 'point-on-plane',
              bodyA,
              pointA: anchorA.origin,
              normalA: anchorA.zAxis,
              bodyB,
              pointB: anchorB.origin,
              offset: planeOff,
            },
            {
              id: `${mate.id}:perp`,
              kind: 'perpendicular',
              bodyA,
              axisA: anchorA.zAxis,
              bodyB,
              axisB: anchorB.zAxis,
            },
          ],
          seedOrientation: orientation,
          seedOffsetMm: planeOff,
          seedSpinDeg: 0,
          seedLateralMm: [0, 0],
        };
      }
      if (isCylA && rA > 0 && !isSphereB && !isCylB) {
        const planeOff = (inside ? -rA : rA) + off;
        return {
          spec: mate,
          bodyA,
          bodyB,
          anchorA,
          anchorB,
          solverMates: [
            {
              id: `${mate.id}:plane`,
              kind: 'point-on-plane',
              bodyA: bodyB,
              pointA: anchorB.origin,
              normalA: anchorB.zAxis,
              bodyB: bodyA,
              pointB: anchorA.origin,
              offset: planeOff,
            },
            {
              id: `${mate.id}:perp`,
              kind: 'perpendicular',
              bodyA,
              axisA: anchorA.zAxis,
              bodyB,
              axisB: anchorB.zAxis,
            },
          ],
          seedOrientation: orientation,
          seedOffsetMm: planeOff,
          seedSpinDeg: 0,
          seedLateralMm: [0, 0],
        };
      }
      if (isCylA && isCylB && (rA > 0 || rB > 0)) {
        const sep = Math.max(0, (inside ? Math.abs(rA - rB) : rA + rB) + off);
        return {
          spec: mate,
          bodyA,
          bodyB,
          anchorA,
          anchorB,
          solverMates: [
            {
              id: `${mate.id}:parallel`,
              kind: 'parallel',
              bodyA,
              axisA: anchorA.zAxis,
              bodyB,
              axisB: anchorB.zAxis,
              orientation: mate.orientation === 'aligned' ? 'aligned' : mate.orientation === 'opposed' ? 'anti-aligned' : 'any',
            },
            {
              id: `${mate.id}:sep`,
              kind: 'line-distance',
              bodyA,
              originA: anchorA.origin,
              axisA: anchorA.zAxis,
              bodyB,
              pointB: anchorB.origin,
              value: sep,
            },
          ],
          seedOrientation: orientation,
          seedOffsetMm: sep,
          seedSpinDeg: 0,
          seedLateralMm: [0, 0],
        };
      }
      if ((isCylA && isSphereB && (rA > 0 || rB > 0)) || (isSphereA && isCylB && (rA > 0 || rB > 0))) {
        const sep = Math.max(0, (inside ? Math.abs(rA - rB) : rA + rB) + off);
        const cylIsA = isCylA;
        return {
          spec: mate,
          bodyA,
          bodyB,
          anchorA,
          anchorB,
          solverMates: [{
            id: mate.id,
            kind: 'line-distance',
            bodyA: cylIsA ? bodyA : bodyB,
            originA: cylIsA ? anchorA.origin : anchorB.origin,
            axisA: cylIsA ? anchorA.zAxis : anchorB.zAxis,
            bodyB: cylIsA ? bodyB : bodyA,
            pointB: cylIsA ? anchorB.origin : anchorA.origin,
            value: sep,
          }],
          seedOrientation: orientation,
          seedOffsetMm: sep,
          seedSpinDeg: 0,
          seedLateralMm: [0, 0],
        };
      }

      return {
        spec: mate,
        bodyA,
        bodyB,
        anchorA,
        anchorB,
        solverMates: [{
          id: mate.id,
          kind: 'coincident-plane',
          bodyA,
          pointA: anchorA.origin,
          normalA: anchorA.zAxis,
          bodyB,
          pointB: anchorB.origin,
          normalB: anchorB.zAxis,
          orientation: orientation === 'aligned' ? 'aligned' : 'anti-aligned',
          offset: off,
        }],
        seedOrientation: orientation,
        seedOffsetMm: off,
        seedSpinDeg: 0,
        seedLateralMm: [0, 0],
      };
    }

    case 'ball': {
      const offsetMm = mate.offsetMm ?? 0;
      const lateralMm: readonly [number, number] = mate.lateralOffsetMm ?? [0, 0];
      const pointA = add(
        add(anchorA.origin, scale(anchorA.zAxis, offsetMm)),
        add(scale(anchorA.xAxis, lateralMm[0]), scale(anchorA.yAxis, lateralMm[1])),
      );
      return {
        spec: mate,
        bodyA,
        bodyB,
        anchorA,
        anchorB,
        solverMates: [{
          id: mate.id,
          kind: 'coincident-point',
          bodyA,
          pointA,
          bodyB,
          pointB: anchorB.origin,
        }],
        seedOrientation: 'aligned',
        seedOffsetMm: offsetMm,
        seedSpinDeg: 0,
        seedLateralMm: lateralMm,
      };
    }

    case 'universal': {
      let angleDeg = driveVal ?? mate.angleDeg;
      if (angleDeg !== undefined && mate.limitsDeg) {
        const [minDeg, maxDeg] = mate.limitsDeg;
        if (angleDeg < minDeg - 1e-9 || angleDeg > maxDeg + 1e-9) {
          limitViolations.push({ mateId: mate.id, kind: 'universal', value: angleDeg, min: minDeg, max: maxDeg, unit: 'deg' });
          if (clampLimits) angleDeg = Math.max(minDeg, Math.min(maxDeg, angleDeg));
        }
      }
      const rad = (angleDeg ?? 0) * DEG2RAD;
      const pinAxisA: Point = add(scale(anchorA.xAxis, Math.cos(rad)), scale(anchorA.yAxis, Math.sin(rad)));
      return {
        spec: mate,
        bodyA,
        bodyB,
        anchorA,
        anchorB,
        solverMates: [
          {
            id: `${mate.id}:pivot`,
            kind: 'coincident-point',
            bodyA,
            pointA: anchorA.origin,
            bodyB,
            pointB: anchorB.origin,
          },
          {
            id: `${mate.id}:cross`,
            kind: 'perpendicular',
            bodyA,
            axisA: pinAxisA,
            bodyB,
            axisB: anchorB.yAxis,
          },
        ],
        seedOrientation: 'aligned',
        seedOffsetMm: 0,
        seedSpinDeg: angleDeg ?? 0,
        seedLateralMm: [0, 0],
      };
    }

    case 'cylindrical': {
      const orientation: AnchorMateOrientation = mate.orientation === 'opposed' ? 'opposed' : 'aligned';
      const solverOrient = mate.orientation === undefined || mate.orientation === 'any'
        ? 'any'
        : mate.orientation === 'aligned'
          ? 'aligned'
          : 'anti-aligned';
      let axialOff = driveVal !== undefined && mate.axialOffsetMm === undefined && mate.angleDeg !== undefined
        ? undefined
        : (driveVal ?? mate.axialOffsetMm);
      let angleDeg = driveVal !== undefined && mate.axialOffsetMm === undefined && mate.angleDeg !== undefined
        ? driveVal
        : mate.angleDeg;
      if (axialOff !== undefined && mate.limitsMm) {
        const [minMm, maxMm] = mate.limitsMm;
        if (axialOff < minMm - 1e-9 || axialOff > maxMm + 1e-9) {
          limitViolations.push({ mateId: mate.id, kind: 'cylindrical', value: axialOff, min: minMm, max: maxMm, unit: 'mm' });
          if (clampLimits) axialOff = Math.max(minMm, Math.min(maxMm, axialOff));
        }
      }
      if (angleDeg !== undefined && mate.limitsDeg) {
        const [minDeg, maxDeg] = mate.limitsDeg;
        if (angleDeg < minDeg - 1e-9 || angleDeg > maxDeg + 1e-9) {
          limitViolations.push({ mateId: mate.id, kind: 'cylindrical', value: angleDeg, min: minDeg, max: maxDeg, unit: 'deg' });
          if (clampLimits) angleDeg = Math.max(minDeg, Math.min(maxDeg, angleDeg));
        }
      }
      if (axialOff !== undefined && angleDeg !== undefined) {
        const rel = relativePoseFromFrames(anchorA, anchorB, orientation, axialOff, angleDeg, [0, 0]);
        return {
          spec: mate,
          bodyA,
          bodyB,
          anchorA,
          anchorB,
          solverMates: [{
            id: mate.id,
            kind: 'fixed-transform',
            bodyA,
            bodyB,
            relativePosition: rel.position,
            relativeRotation: rel.rotation,
          }],
          seedOrientation: orientation,
          seedOffsetMm: axialOff,
          seedSpinDeg: angleDeg,
          seedLateralMm: [0, 0],
        };
      }
      if (axialOff !== undefined) {
        return {
          spec: mate,
          bodyA,
          bodyB,
          anchorA,
          anchorB,
          solverMates: [{
            id: mate.id,
            kind: 'revolute',
            bodyA,
            originA: add(anchorA.origin, scale(anchorA.zAxis, axialOff)),
            axisA: anchorA.zAxis,
            bodyB,
            originB: anchorB.origin,
            axisB: anchorB.zAxis,
            orientation: orientation === 'aligned' ? 'aligned' : 'anti-aligned',
          }],
          seedOrientation: orientation,
          seedOffsetMm: axialOff,
          seedSpinDeg: 0,
          seedLateralMm: [0, 0],
        };
      }
      if (angleDeg !== undefined) {
        const rad = angleDeg * DEG2RAD;
        const refA: Point = add(scale(anchorA.xAxis, Math.cos(rad)), scale(anchorA.yAxis, Math.sin(rad)));
        return {
          spec: mate,
          bodyA,
          bodyB,
          anchorA,
          anchorB,
          solverMates: [{
            id: mate.id,
            kind: 'prismatic',
            bodyA,
            originA: anchorA.origin,
            axisA: anchorA.zAxis,
            refA,
            bodyB,
            originB: anchorB.origin,
            axisB: anchorB.zAxis,
            refB: anchorB.xAxis,
            orientation: orientation === 'aligned' ? 'aligned' : 'anti-aligned',
          }],
          seedOrientation: orientation,
          seedOffsetMm: 0,
          seedSpinDeg: angleDeg,
          seedLateralMm: [0, 0],
        };
      }
      return {
        spec: mate,
        bodyA,
        bodyB,
        anchorA,
        anchorB,
        solverMates: [{
          id: mate.id,
          kind: 'concentric',
          bodyA,
          originA: anchorA.origin,
          axisA: anchorA.zAxis,
          bodyB,
          originB: anchorB.origin,
          axisB: anchorB.zAxis,
          orientation: solverOrient,
        }],
        seedOrientation: orientation,
        seedOffsetMm: 0,
        seedSpinDeg: 0,
        seedLateralMm: [0, 0],
      };
    }

    case 'coincident': {
      const orientation: AnchorMateOrientation = mate.orientation ?? 'opposed';
      const offsetMm = driveVal ?? mate.offsetMm ?? 0;
      return {
        spec: mate,
        bodyA,
        bodyB,
        anchorA,
        anchorB,
        solverMates: [{
          id: mate.id,
          kind: 'coincident-plane',
          bodyA,
          pointA: anchorA.origin,
          normalA: anchorA.zAxis,
          bodyB,
          pointB: anchorB.origin,
          normalB: anchorB.zAxis,
          orientation: orientation === 'aligned' ? 'aligned' : 'anti-aligned',
          offset: offsetMm,
        }],
        seedOrientation: orientation,
        seedOffsetMm: offsetMm,
        seedSpinDeg: 0,
        seedLateralMm: [0, 0],
      };
    }

    case 'concentric': {
      const orientation: AnchorMateOrientation = mate.orientation === 'opposed' ? 'opposed' : 'aligned';
      const solverOrient = mate.orientation === undefined || mate.orientation === 'any'
        ? 'any'
        : mate.orientation === 'aligned'
          ? 'aligned'
          : 'anti-aligned';
      const axialOff = driveVal ?? mate.axialOffsetMm;
      const solverMates: AssemblyMate3D[] = axialOff !== undefined
        ? [{
            id: mate.id,
            kind: 'revolute',
            bodyA,
            originA: add(anchorA.origin, scale(anchorA.zAxis, axialOff)),
            axisA: anchorA.zAxis,
            bodyB,
            originB: anchorB.origin,
            axisB: anchorB.zAxis,
            orientation: orientation === 'aligned' ? 'aligned' : 'anti-aligned',
          }]
        : [{
            id: mate.id,
            kind: 'concentric',
            bodyA,
            originA: anchorA.origin,
            axisA: anchorA.zAxis,
            bodyB,
            originB: anchorB.origin,
            axisB: anchorB.zAxis,
            orientation: solverOrient,
          }];
      return {
        spec: mate,
        bodyA,
        bodyB,
        anchorA,
        anchorB,
        solverMates,
        seedOrientation: orientation,
        seedOffsetMm: axialOff ?? 0,
        seedSpinDeg: 0,
        seedLateralMm: [0, 0],
      };
    }

    case 'distance': {
      const distVal = driveVal ?? mate.distanceMm;
      const mode = mate.mode ?? 'planar';
      const orientation: AnchorMateOrientation = mate.orientation === 'aligned' ? 'aligned' : 'opposed';
      if (mode === 'point') {
        return {
          spec: mate,
          bodyA,
          bodyB,
          anchorA,
          anchorB,
          solverMates: [{
            id: mate.id,
            kind: 'distance',
            bodyA,
            pointA: anchorA.origin,
            bodyB,
            pointB: anchorB.origin,
            value: Math.abs(distVal),
          }],
          seedOrientation: orientation,
          seedOffsetMm: distVal,
          seedSpinDeg: 0,
          seedLateralMm: [0, 0],
        };
      }
      return {
        spec: mate,
        bodyA,
        bodyB,
        anchorA,
        anchorB,
        solverMates: [{
          id: mate.id,
          kind: 'coincident-plane',
          bodyA,
          pointA: anchorA.origin,
          normalA: anchorA.zAxis,
          bodyB,
          pointB: anchorB.origin,
          normalB: anchorB.zAxis,
          orientation: orientation === 'aligned' ? 'aligned' : 'anti-aligned',
          offset: distVal,
        }],
        seedOrientation: orientation,
        seedOffsetMm: distVal,
        seedSpinDeg: 0,
        seedLateralMm: [0, 0],
      };
    }

    case 'revolute': {
      const orientation: AnchorMateOrientation = mate.orientation ?? 'aligned';
      const axialOff = mate.axialOffsetMm ?? 0;
      let angleDeg = driveVal ?? mate.angleDeg;
      if (angleDeg !== undefined && mate.limitsDeg) {
        const [minDeg, maxDeg] = mate.limitsDeg;
        if (angleDeg < minDeg - 1e-9 || angleDeg > maxDeg + 1e-9) {
          limitViolations.push({ mateId: mate.id, kind: 'revolute', value: angleDeg, min: minDeg, max: maxDeg, unit: 'deg' });
          if (clampLimits) angleDeg = Math.max(minDeg, Math.min(maxDeg, angleDeg));
        }
      }
      if (angleDeg !== undefined) {
        const rel = relativePoseFromFrames(anchorA, anchorB, orientation, axialOff, angleDeg, [0, 0]);
        return {
          spec: mate,
          bodyA,
          bodyB,
          anchorA,
          anchorB,
          solverMates: [{
            id: mate.id,
            kind: 'fixed-transform',
            bodyA,
            bodyB,
            relativePosition: rel.position,
            relativeRotation: rel.rotation,
          }],
          seedOrientation: orientation,
          seedOffsetMm: axialOff,
          seedSpinDeg: angleDeg,
          seedLateralMm: [0, 0],
        };
      }
      return {
        spec: mate,
        bodyA,
        bodyB,
        anchorA,
        anchorB,
        solverMates: [{
          id: mate.id,
          kind: 'revolute',
          bodyA,
          originA: add(anchorA.origin, scale(anchorA.zAxis, axialOff)),
          axisA: anchorA.zAxis,
          bodyB,
          originB: anchorB.origin,
          axisB: anchorB.zAxis,
          orientation: orientation === 'aligned' ? 'aligned' : 'anti-aligned',
        }],
        seedOrientation: orientation,
        seedOffsetMm: axialOff,
        seedSpinDeg: 0,
        seedLateralMm: [0, 0],
      };
    }

    case 'slider': {
      const orientation: AnchorMateOrientation = mate.orientation ?? 'aligned';
      const spinDeg = mate.spinDeg ?? 0;
      let travelMm = driveVal ?? mate.travelMm;
      if (travelMm !== undefined && mate.limitsMm) {
        const [minMm, maxMm] = mate.limitsMm;
        if (travelMm < minMm - 1e-9 || travelMm > maxMm + 1e-9) {
          limitViolations.push({ mateId: mate.id, kind: 'slider', value: travelMm, min: minMm, max: maxMm, unit: 'mm' });
          if (clampLimits) travelMm = Math.max(minMm, Math.min(maxMm, travelMm));
        }
      }
      if (travelMm !== undefined) {
        const rel = relativePoseFromFrames(anchorA, anchorB, orientation, travelMm, spinDeg, [0, 0]);
        return {
          spec: mate,
          bodyA,
          bodyB,
          anchorA,
          anchorB,
          solverMates: [{
            id: mate.id,
            kind: 'fixed-transform',
            bodyA,
            bodyB,
            relativePosition: rel.position,
            relativeRotation: rel.rotation,
          }],
          seedOrientation: orientation,
          seedOffsetMm: travelMm,
          seedSpinDeg: spinDeg,
          seedLateralMm: [0, 0],
        };
      }
      const rad = spinDeg * DEG2RAD;
      const refA: Point = add(scale(anchorA.xAxis, Math.cos(rad)), scale(anchorA.yAxis, Math.sin(rad)));
      return {
        spec: mate,
        bodyA,
        bodyB,
        anchorA,
        anchorB,
        solverMates: [{
          id: mate.id,
          kind: 'prismatic',
          bodyA,
          originA: anchorA.origin,
          axisA: anchorA.zAxis,
          refA,
          bodyB,
          originB: anchorB.origin,
          axisB: anchorB.zAxis,
          refB: anchorB.xAxis,
          orientation: orientation === 'aligned' ? 'aligned' : 'anti-aligned',
        }],
        seedOrientation: orientation,
        seedOffsetMm: 0,
        seedSpinDeg: spinDeg,
        seedLateralMm: [0, 0],
      };
    }

    case 'width': {
      const orientation: AnchorMateOrientation = mate.orientation ?? 'aligned';
      return {
        spec: mate,
        bodyA,
        bodyB,
        anchorA,
        anchorB,
        solverMates: [{
          id: mate.id,
          kind: 'coincident-plane',
          bodyA,
          pointA: anchorA.origin,
          normalA: anchorA.zAxis,
          bodyB,
          pointB: anchorB.origin,
          normalB: anchorB.zAxis,
          orientation: orientation === 'aligned' ? 'aligned' : 'anti-aligned',
          offset: 0,
        }],
        seedOrientation: orientation,
        seedOffsetMm: 0,
        seedSpinDeg: 0,
        seedLateralMm: [0, 0],
      };
    }

    case 'slot': {
      if (!(Number.isFinite(mate.slotLengthMm) && mate.slotLengthMm > 0)) {
        throw new CadAssemblyError(CadAssemblyDiagnosticCode.INPUT, `slot mate "${mate.id}" slotLengthMm must be positive`);
      }
      const orientation: AnchorMateOrientation = mate.orientation ?? 'aligned';
      const axialOff = mate.axialOffsetMm ?? 0;
      const spinDeg = mate.spinDeg ?? 0;
      const halfLen = 0.5 * mate.slotLengthMm;
      const limMin = mate.limitsMm ? Math.max(-halfLen, mate.limitsMm[0]) : -halfLen;
      const limMax = mate.limitsMm ? Math.min(halfLen, mate.limitsMm[1]) : halfLen;
      let posMm = driveVal ?? mate.positionMm ?? (mate.fraction !== undefined ? (mate.fraction - 0.5) * mate.slotLengthMm : undefined);
      if (posMm !== undefined) {
        if (posMm < limMin - 1e-9 || posMm > limMax + 1e-9) {
          limitViolations.push({ mateId: mate.id, kind: 'slot', value: posMm, min: limMin, max: limMax, unit: 'mm' });
          if (clampLimits) posMm = Math.max(limMin, Math.min(limMax, posMm));
        }
      }
      if (posMm !== undefined || (mate.slotRadiusMm !== undefined && mate.slotRadiusMm > 0)) {
        const s = posMm ?? 0;
        let lateralMm: readonly [number, number] = [s, 0];
        if (mate.slotRadiusMm !== undefined) {
          if (!(Number.isFinite(mate.slotRadiusMm) && mate.slotRadiusMm > 0)) {
            throw new CadAssemblyError(CadAssemblyDiagnosticCode.INPUT, `slot mate "${mate.id}" slotRadiusMm must be positive`);
          }
          const r = mate.slotRadiusMm;
          const phi = s / r;
          lateralMm = [r * Math.sin(phi), r * (Math.cos(phi) - 1)];
        }
        const rel = relativePoseFromFrames(anchorA, anchorB, orientation, axialOff, spinDeg, lateralMm);
        return {
          spec: mate,
          bodyA,
          bodyB,
          anchorA,
          anchorB,
          solverMates: [{
            id: mate.id,
            kind: 'fixed-transform',
            bodyA,
            bodyB,
            relativePosition: rel.position,
            relativeRotation: rel.rotation,
          }],
          seedOrientation: orientation,
          seedOffsetMm: axialOff,
          seedSpinDeg: spinDeg,
          seedLateralMm: lateralMm,
        };
      }
      const originA = axialOff !== 0 ? add(anchorA.origin, scale(anchorA.zAxis, axialOff)) : anchorA.origin;
      const refA = orientation === 'aligned' ? anchorA.zAxis : scale(anchorA.zAxis, -1);
      return {
        spec: mate,
        bodyA,
        bodyB,
        anchorA,
        anchorB,
        solverMates: [{
          id: mate.id,
          kind: 'prismatic',
          bodyA,
          originA,
          axisA: anchorA.xAxis,
          refA,
          bodyB,
          originB: anchorB.origin,
          axisB: anchorB.xAxis,
          refB: anchorB.zAxis,
          orientation: 'aligned',
        }],
        seedOrientation: orientation,
        seedOffsetMm: axialOff,
        seedSpinDeg: spinDeg,
        seedLateralMm: [0, 0],
      };
    }

    case 'screw': {
      const orientation: AnchorMateOrientation = mate.orientation ?? 'aligned';
      const lead = kmc_resolveScrewLeadMm(mate);
      const baseOff = mate.axialOffsetMm ?? 0;
      let angleDeg = driveVal ?? mate.angleDeg ?? (mate.travelMm !== undefined ? (mate.travelMm / lead) * 360 : undefined);
      if (angleDeg !== undefined && mate.limitsDeg) {
        const [minDeg, maxDeg] = mate.limitsDeg;
        if (angleDeg < minDeg - 1e-9 || angleDeg > maxDeg + 1e-9) {
          limitViolations.push({ mateId: mate.id, kind: 'screw', value: angleDeg, min: minDeg, max: maxDeg, unit: 'deg' });
          if (clampLimits) angleDeg = Math.max(minDeg, Math.min(maxDeg, angleDeg));
        }
      }
      if (angleDeg !== undefined) {
        let axialTravel = lead * (angleDeg / 360);
        if (mate.limitsMm) {
          const [minMm, maxMm] = mate.limitsMm;
          if (axialTravel < minMm - 1e-9 || axialTravel > maxMm + 1e-9) {
            limitViolations.push({ mateId: mate.id, kind: 'screw', value: axialTravel, min: minMm, max: maxMm, unit: 'mm' });
            if (clampLimits) {
              axialTravel = Math.max(minMm, Math.min(maxMm, axialTravel));
              angleDeg = (axialTravel / lead) * 360;
            }
          }
        }
        const totalOff = baseOff + axialTravel;
        const rel = relativePoseFromFrames(anchorA, anchorB, orientation, totalOff, angleDeg, [0, 0]);
        return {
          spec: mate,
          bodyA,
          bodyB,
          anchorA,
          anchorB,
          solverMates: [{
            id: mate.id,
            kind: 'fixed-transform',
            bodyA,
            bodyB,
            relativePosition: rel.position,
            relativeRotation: rel.rotation,
          }],
          seedOrientation: orientation,
          seedOffsetMm: totalOff,
          seedSpinDeg: angleDeg,
          seedLateralMm: [0, 0],
        };
      }
      return {
        spec: mate,
        bodyA,
        bodyB,
        anchorA,
        anchorB,
        solverMates: [{
          id: mate.id,
          kind: 'revolute',
          bodyA,
          originA: add(anchorA.origin, scale(anchorA.zAxis, baseOff)),
          axisA: anchorA.zAxis,
          bodyB,
          originB: anchorB.origin,
          axisB: anchorB.zAxis,
          orientation: orientation === 'aligned' ? 'aligned' : 'anti-aligned',
        }],
        seedOrientation: orientation,
        seedOffsetMm: baseOff,
        seedSpinDeg: 0,
        seedLateralMm: [0, 0],
      };
    }

    case 'path': {
      const orientation: AnchorMateOrientation = mate.orientation ?? 'aligned';
      const axialOff = mate.axialOffsetMm ?? 0;
      const spinDeg = mate.spinDeg ?? 0;
      const wps = mate.waypoints && mate.waypoints.length >= 2 ? mate.waypoints : null;
      let totalLen = mate.pathLengthMm ?? 20;
      if (wps) {
        totalLen = 0;
        for (let i = 0; i < wps.length - 1; i++) {
          totalLen += len(sub(wps[i + 1] as Point, wps[i] as Point));
        }
      }
      if (!(Number.isFinite(totalLen) && totalLen > 0)) {
        throw new CadAssemblyError(CadAssemblyDiagnosticCode.INPUT, `path mate "${mate.id}" pathLengthMm must be positive`);
      }
      const halfLen = 0.5 * totalLen;
      const limMin = mate.limitsMm ? mate.limitsMm[0] : -halfLen;
      const limMax = mate.limitsMm ? mate.limitsMm[1] : halfLen;
      let posMm = driveVal
        ?? mate.positionMm
        ?? (mate.parametricT !== undefined ? (mate.parametricT - 0.5) * totalLen : undefined);
      if (posMm !== undefined && mate.limitsMm) {
        if (posMm < limMin - 1e-9 || posMm > limMax + 1e-9) {
          limitViolations.push({ mateId: mate.id, kind: 'path', value: posMm, min: limMin, max: limMax, unit: 'mm' });
          if (clampLimits) posMm = Math.max(limMin, Math.min(limMax, posMm));
        }
      }
      if (wps && posMm !== undefined) {
        const station = evaluateWaypointStation(wps, posMm + halfLen, anchorA.zAxis);
        const stationAnchor = definePartAnchor({
          name: `${anchorA.name}_wp`,
          origin: station.point,
          zAxis: station.normal,
          xAxis: mate.followTangent === false ? anchorA.xAxis : station.tangent,
          kind: 'explicit',
        });
        const rel = relativePoseFromFrames(stationAnchor, anchorB, orientation, axialOff, spinDeg, [0, 0]);
        return {
          spec: mate,
          bodyA,
          bodyB,
          anchorA: stationAnchor,
          anchorB,
          solverMates: [{
            id: mate.id,
            kind: 'fixed-transform',
            bodyA,
            bodyB,
            relativePosition: rel.position,
            relativeRotation: rel.rotation,
          }],
          seedOrientation: orientation,
          seedOffsetMm: axialOff,
          seedSpinDeg: spinDeg,
          seedLateralMm: [0, 0],
        };
      }
      if (posMm !== undefined || (mate.pathRadiusMm !== undefined && mate.pathRadiusMm > 0)) {
        const s = posMm ?? 0;
        let lateralMm: readonly [number, number] = [s, 0];
        if (mate.pathRadiusMm !== undefined) {
          if (!(Number.isFinite(mate.pathRadiusMm) && mate.pathRadiusMm > 0)) {
            throw new CadAssemblyError(CadAssemblyDiagnosticCode.INPUT, `path mate "${mate.id}" pathRadiusMm must be positive`);
          }
          const r = mate.pathRadiusMm;
          const phi = s / r;
          lateralMm = [r * Math.sin(phi), r * (Math.cos(phi) - 1)];
        }
        const rel = relativePoseFromFrames(anchorA, anchorB, orientation, axialOff, spinDeg, lateralMm);
        return {
          spec: mate,
          bodyA,
          bodyB,
          anchorA,
          anchorB,
          solverMates: [{
            id: mate.id,
            kind: 'fixed-transform',
            bodyA,
            bodyB,
            relativePosition: rel.position,
            relativeRotation: rel.rotation,
          }],
          seedOrientation: orientation,
          seedOffsetMm: axialOff,
          seedSpinDeg: spinDeg,
          seedLateralMm: lateralMm,
        };
      }
      let guideAnchor = anchorA;
      if (wps) {
        const station = evaluateWaypointStation(wps, halfLen, anchorA.zAxis);
        guideAnchor = definePartAnchor({
          name: `${anchorA.name}_wp0`,
          origin: station.point,
          zAxis: station.normal,
          xAxis: station.tangent,
          kind: 'explicit',
        });
      }
      const originA = axialOff !== 0 ? add(guideAnchor.origin, scale(guideAnchor.zAxis, axialOff)) : guideAnchor.origin;
      const refA = orientation === 'aligned' ? guideAnchor.zAxis : scale(guideAnchor.zAxis, -1);
      return {
        spec: mate,
        bodyA,
        bodyB,
        anchorA: guideAnchor,
        anchorB,
        solverMates: [{
          id: mate.id,
          kind: 'prismatic',
          bodyA,
          originA,
          axisA: guideAnchor.xAxis,
          refA,
          bodyB,
          originB: anchorB.origin,
          axisB: anchorB.xAxis,
          refB: anchorB.zAxis,
          orientation: 'aligned',
        }],
        seedOrientation: orientation,
        seedOffsetMm: axialOff,
        seedSpinDeg: spinDeg,
        seedLateralMm: [0, 0],
      };
    }

    case 'cam':
    case 'cam-follower': {
      const orientation: AnchorMateOrientation = mate.orientation ?? 'aligned';
      const camAngle = mate.camMateId && Object.prototype.hasOwnProperty.call(drives, mate.camMateId)
        ? drives[mate.camMateId]
        : (driveVal ?? mate.angleDeg ?? 0);
      const profileLift = mate.profile ? evaluateCamLiftMm(mate.profile, camAngle + (mate.phaseOffsetDeg ?? 0)) : 0;
      const lift = (mate.baseOffsetMm ?? 0) + (mate.scaleFactor ?? 1) * profileLift;
      if (mate.camMateId) {
        const rel = relativePoseFromFrames(anchorA, anchorB, orientation, lift, 0, [0, 0]);
        return {
          spec: mate,
          bodyA,
          bodyB,
          anchorA,
          anchorB,
          solverMates: [{
            id: mate.id,
            kind: 'fixed-transform',
            bodyA,
            bodyB,
            relativePosition: rel.position,
            relativeRotation: rel.rotation,
          }],
          seedOrientation: orientation,
          seedOffsetMm: lift,
          seedSpinDeg: 0,
          seedLateralMm: [0, 0],
        };
      }
      return {
        spec: mate,
        bodyA,
        bodyB,
        anchorA,
        anchorB,
        solverMates: [{
          id: mate.id,
          kind: 'point-on-plane',
          bodyA,
          pointA: anchorA.origin,
          normalA: anchorA.zAxis,
          bodyB,
          pointB: anchorB.origin,
          offset: lift,
        }],
        seedOrientation: orientation,
        seedOffsetMm: lift,
        seedSpinDeg: 0,
        seedLateralMm: [0, 0],
      };
    }

    case 'gear': {
      const orientation: AnchorMateOrientation = mate.orientation ?? 'aligned';
      const solverMates: AssemblyMate3D[] = [{
        id: mate.driverRadiusMm !== undefined && mate.drivenRadiusMm !== undefined ? `${mate.id}:axes` : mate.id,
        kind: 'parallel',
        bodyA,
        axisA: anchorA.zAxis,
        bodyB,
        axisB: anchorB.zAxis,
        orientation: mate.orientation === 'opposed' ? 'anti-aligned' : mate.orientation === 'aligned' ? 'aligned' : 'any',
      }];
      const hasRadii = mate.driverRadiusMm !== undefined && mate.drivenRadiusMm !== undefined && mate.driverRadiusMm > 0 && mate.drivenRadiusMm > 0;
      const centerDist = hasRadii
        ? (mate.direction === 'same' ? Math.abs(mate.driverRadiusMm! - mate.drivenRadiusMm!) : mate.driverRadiusMm! + mate.drivenRadiusMm!)
        : 0;
      if (hasRadii) {
        solverMates.push({
          id: `${mate.id}:pitch`,
          kind: 'line-distance',
          bodyA,
          originA: anchorA.origin,
          axisA: anchorA.zAxis,
          bodyB,
          pointB: anchorB.origin,
          value: centerDist,
        });
      }
      return {
        spec: mate,
        bodyA,
        bodyB,
        anchorA,
        anchorB,
        solverMates,
        seedOrientation: orientation,
        seedOffsetMm: centerDist,
        seedSpinDeg: 0,
        seedLateralMm: [0, 0],
      };
    }

    case 'rack-pinion': {
      const orientation: AnchorMateOrientation = mate.orientation ?? 'aligned';
      const pitchR = mate.pitchRadiusMm ?? (mate.pitchDiameterMm !== undefined ? 0.5 * mate.pitchDiameterMm : undefined);
      const solverMates: AssemblyMate3D[] = [{
        id: pitchR !== undefined && pitchR > 0 ? `${mate.id}:perp` : mate.id,
        kind: 'perpendicular',
        bodyA,
        axisA: anchorA.zAxis,
        bodyB,
        axisB: anchorB.xAxis,
      }];
      if (pitchR !== undefined && pitchR > 0) {
        solverMates.push({
          id: `${mate.id}:pitch`,
          kind: 'point-on-plane',
          bodyA: bodyB,
          pointA: anchorB.origin,
          normalA: anchorB.zAxis,
          bodyB: bodyA,
          pointB: anchorA.origin,
          offset: pitchR,
        });
      }
      return {
        spec: mate,
        bodyA,
        bodyB,
        anchorA,
        anchorB,
        solverMates,
        seedOrientation: orientation,
        seedOffsetMm: pitchR ?? 0,
        seedSpinDeg: 0,
        seedLateralMm: [0, 0],
      };
    }

    default:
      throw new CadAssemblyError(CadAssemblyDiagnosticCode.INPUT, `coupler mate "${mate.id}" cannot be compiled as a direct body mate`);
  }
}

/** Deterministic BFS pose seeding from grounded bodies so multi-link chains start near exact closure. */
function seedInitialPoses(
  leaves: readonly FlattenedAssemblyLeaf[],
  compiledMates: readonly CompiledMate[],
): Map<string, RigidPose3D> {
  const poses = new Map<string, RigidPose3D>();
  const seeded = new Set<string>();
  const queue: string[] = [];

  for (const leaf of leaves) {
    poses.set(leaf.id, leaf.initialPose);
    if (leaf.fixed) {
      seeded.add(leaf.id);
      queue.push(leaf.id);
    }
  }
  // If no body is grounded, seed from the first body so connected mates still pre-align cleanly.
  if (queue.length === 0 && leaves.length > 0) {
    seeded.add(leaves[0].id);
    queue.push(leaves[0].id);
  }

  const adj = new Map<string, CompiledMate[]>();
  for (const cm of compiledMates) {
    const la = adj.get(cm.bodyA);
    if (la) la.push(cm); else adj.set(cm.bodyA, [cm]);
    const lb = adj.get(cm.bodyB);
    if (lb) lb.push(cm); else adj.set(cm.bodyB, [cm]);
  }

  const leafById = new Map(leaves.map(l => [l.id, l]));
  let head = 0;
  while (head < queue.length) {
    const curId = queue[head++];
    const curPose = poses.get(curId)!;
    for (const cm of adj.get(curId) ?? []) {
      const forward = cm.bodyA === curId;
      const nextId = forward ? cm.bodyB : cm.bodyA;
      if (seeded.has(nextId)) continue;
      const curLeaf = leafById.get(curId)!;
      const nextLeaf = leafById.get(nextId)!;
      const curAnchor = forward ? cm.anchorA : cm.anchorB;
      const nextAnchor = forward ? cm.anchorB : cm.anchorA;
      const fixedPart: AnchoredPart = { id: curId, brep: curLeaf.brep, anchors: { __a: curAnchor } };
      const movingPart: AnchoredPart = { id: nextId, brep: nextLeaf.brep, anchors: { __b: nextAnchor } };
      let seedOffset = forward ? cm.seedOffsetMm : -cm.seedOffsetMm;
      let seedSpin = forward ? cm.seedSpinDeg : -cm.seedSpinDeg;
      if (cm.preserveRelativePose) {
        const nextPose = forward
          ? composePoses(curPose, cm.preserveRelativePose)
          : composePoses(curPose, invertRigidPose(cm.preserveRelativePose));
        poses.set(nextId, nextPose);
        seeded.add(nextId);
        queue.push(nextId);
        continue;
      }
      // Ball joint (`coincident-point` only): preserve user's 3D orientation and translate pivot to socket.
      if (cm.solverMates.length === 1 && cm.solverMates[0].kind === 'coincident-point') {
        const sm = cm.solverMates[0];
        const fixedPt = transformPointByPose(curPose, forward ? sm.pointA : sm.pointB);
        const movingPt = transformPointByPose(nextLeaf.initialPose, forward ? sm.pointB : sm.pointA);
        poses.set(nextId, {
          position: add(nextLeaf.initialPose.position, sub(fixedPt, movingPt)),
          rotation: nextLeaf.initialPose.rotation,
        });
        seeded.add(nextId);
        queue.push(nextId);
        continue;
      }
      // Universal joint (`coincident-point` + `perpendicular` Cardan cross-pin):
      if (cm.spec.kind === 'universal') {
        const targetWorld = transformPartAnchor(curAnchor, curPose);
        const movingWorld = transformPartAnchor(nextAnchor, nextLeaf.initialPose);
        let seededPose: RigidPose3D = {
          position: add(nextLeaf.initialPose.position, sub(targetWorld.origin, movingWorld.origin)),
          rotation: nextLeaf.initialPose.rotation,
        };
        const perpSm = cm.solverMates.find(m => m.kind === 'perpendicular');
        if (perpSm && perpSm.kind === 'perpendicular') {
          const fixedAxis = transformDirByPose(curPose, forward ? perpSm.axisA : perpSm.axisB);
          const movAxis = transformDirByPose(seededPose, forward ? perpSm.axisB : perpSm.axisA);
          const d = Math.max(-1, Math.min(1, dot(unit(fixedAxis), unit(movAxis))));
          if (Math.abs(d) > 1e-6) {
            const theta0 = Math.acos(d);
            let k = cross(fixedAxis, movAxis);
            if (!(len(k) > 1e-6)) k = targetWorld.zAxis;
            const dq = axisAngleToQuat(k, 0.5 * Math.PI - theta0);
            seededPose = rotatePoseAroundWorldPoint(seededPose, targetWorld.origin, dq);
          }
        }
        poses.set(nextId, seededPose);
        seeded.add(nextId);
        queue.push(nextId);
        continue;
      }
      // Angle mate (or standalone parallel/perpendicular orientation mate without coincident frame lock):
      if (
        cm.spec.kind === 'angle' ||
        (cm.solverMates.length === 1 && (cm.solverMates[0].kind === 'parallel' || cm.solverMates[0].kind === 'perpendicular'))
      ) {
        const sm = cm.solverMates[0];
        const movingWorld = transformPartAnchor(nextAnchor, nextLeaf.initialPose);
        let fixedDir: Point;
        let movDir: Point;
        let targetAngleRad = 0;
        if (sm.kind === 'angle') {
          fixedDir = transformDirByPose(curPose, forward ? sm.axisA : sm.axisB);
          movDir = transformDirByPose(nextLeaf.initialPose, forward ? sm.axisB : sm.axisA);
          targetAngleRad = sm.value;
        } else if (sm.kind === 'perpendicular') {
          fixedDir = transformDirByPose(curPose, forward ? sm.axisA : sm.axisB);
          movDir = transformDirByPose(nextLeaf.initialPose, forward ? sm.axisB : sm.axisA);
          targetAngleRad = 0.5 * Math.PI;
        } else if (sm.kind === 'parallel') {
          fixedDir = transformDirByPose(curPose, forward ? sm.axisA : sm.axisB);
          movDir = transformDirByPose(nextLeaf.initialPose, forward ? sm.axisB : sm.axisA);
          const d0 = dot(unit(fixedDir), unit(movDir));
          targetAngleRad = sm.orientation === 'anti-aligned' ? Math.PI : sm.orientation === 'aligned' ? 0 : (d0 >= 0 ? 0 : Math.PI);
        } else {
          fixedDir = [0, 0, 1];
          movDir = [0, 0, 1];
        }
        const u = unit(fixedDir);
        const v = unit(movDir);
        const theta0 = Math.acos(Math.max(-1, Math.min(1, dot(u, v))));
        let seededPose = nextLeaf.initialPose;
        if (Math.abs(targetAngleRad - theta0) > 1e-9) {
          let k = cross(u, v);
          if (!(len(k) > 1e-6)) {
            const targetWorld = transformPartAnchor(curAnchor, curPose);
            k = len(cross(u, targetWorld.xAxis)) > 1e-6 ? cross(u, targetWorld.xAxis) : cross(u, targetWorld.yAxis);
          }
          const dq = axisAngleToQuat(k, targetAngleRad - theta0);
          seededPose = rotatePoseAroundWorldPoint(seededPose, movingWorld.origin, dq);
        }
        poses.set(nextId, seededPose);
        seeded.add(nextId);
        queue.push(nextId);
        continue;
      }
      // Point-on-plane / Cylinder-on-plane / Rack-pinion / Direct Cam contact seeding:
      if (cm.solverMates.some(m => m.kind === 'point-on-plane' || m.kind === 'line-distance')) {
        let seededPose = nextLeaf.initialPose;
        const movingWorld0 = transformPartAnchor(nextAnchor, seededPose);
        const parSm = cm.solverMates.find(m => m.kind === 'parallel');
        if (parSm && parSm.kind === 'parallel') {
          const u = unit(transformDirByPose(curPose, parSm.bodyA === curId ? parSm.axisA : parSm.axisB));
          const v = unit(transformDirByPose(seededPose, parSm.bodyA === curId ? parSm.axisB : parSm.axisA));
          const d0 = Math.max(-1, Math.min(1, dot(u, v)));
          const want = parSm.orientation === 'anti-aligned' ? Math.PI : parSm.orientation === 'aligned' ? 0 : (d0 >= 0 ? 0 : Math.PI);
          const theta0 = Math.acos(d0);
          if (Math.abs(want - theta0) > 1e-9) {
            let k = cross(u, v);
            if (!(len(k) > 1e-6)) k = Math.abs(u[0]) < 0.9 ? cross(u, [1, 0, 0]) : cross(u, [0, 1, 0]);
            seededPose = rotatePoseAroundWorldPoint(seededPose, movingWorld0.origin, axisAngleToQuat(k, want - theta0));
          }
        }
        const perpSm = cm.solverMates.find(m => m.kind === 'perpendicular');
        if (perpSm && perpSm.kind === 'perpendicular') {
          const u = unit(transformDirByPose(curPose, perpSm.bodyA === curId ? perpSm.axisA : perpSm.axisB));
          const v = unit(transformDirByPose(seededPose, perpSm.bodyA === curId ? perpSm.axisB : perpSm.axisA));
          const theta0 = Math.acos(Math.max(-1, Math.min(1, dot(u, v))));
          if (Math.abs(0.5 * Math.PI - theta0) > 1e-9) {
            let k = cross(u, v);
            if (!(len(k) > 1e-6)) k = Math.abs(u[0]) < 0.9 ? cross(u, [1, 0, 0]) : cross(u, [0, 1, 0]);
            seededPose = rotatePoseAroundWorldPoint(seededPose, movingWorld0.origin, axisAngleToQuat(k, 0.5 * Math.PI - theta0));
          }
        }
        const popSm = cm.solverMates.find(m => m.kind === 'point-on-plane');
        if (popSm && popSm.kind === 'point-on-plane') {
          if (popSm.bodyA === curId) {
            const pPlane = transformPointByPose(curPose, popSm.pointA);
            const nPlane = unit(transformDirByPose(curPose, popSm.normalA));
            const pPt = transformPointByPose(seededPose, popSm.pointB);
            const curSigned = dot(sub(pPt, pPlane), nPlane);
            const shift = scale(nPlane, (popSm.offset ?? 0) - curSigned);
            seededPose = { position: add(seededPose.position, shift), rotation: seededPose.rotation };
          } else {
            const pPt = transformPointByPose(curPose, popSm.pointB);
            const pPlane = transformPointByPose(seededPose, popSm.pointA);
            const nPlane = unit(transformDirByPose(seededPose, popSm.normalA));
            const curSigned = dot(sub(pPt, pPlane), nPlane);
            const shift = scale(nPlane, curSigned - (popSm.offset ?? 0));
            seededPose = { position: add(seededPose.position, shift), rotation: seededPose.rotation };
          }
        }
        const ldSm = cm.solverMates.find(m => m.kind === 'line-distance');
        if (ldSm && ldSm.kind === 'line-distance') {
          const lineOnCur = ldSm.bodyA === curId;
          const oLine = transformPointByPose(lineOnCur ? curPose : seededPose, ldSm.originA);
          const aLine = unit(transformDirByPose(lineOnCur ? curPose : seededPose, ldSm.axisA));
          const pPt = transformPointByPose(lineOnCur ? seededPose : curPose, ldSm.pointB);
          const diff = sub(pPt, oLine);
          const radial = sub(diff, scale(aLine, dot(diff, aLine)));
          const rLen = len(radial);
          const dir = rLen > 1e-9
            ? scale(radial, 1 / rLen)
            : (Math.abs(aLine[0]) < 0.9 ? unit(sub([1, 0, 0], scale(aLine, aLine[0]))) : unit(sub([0, 1, 0], scale(aLine, aLine[1]))));
          const deltaMag = (ldSm.value - rLen) * (lineOnCur ? 1 : -1);
          seededPose = { position: add(seededPose.position, scale(dir, deltaMag)), rotation: seededPose.rotation };
        }
        poses.set(nextId, seededPose);
        seeded.add(nextId);
        queue.push(nextId);
        continue;
      }
      // For pure Euclidean point-distance mates (or sphere-sphere tangent), preserve the user's initial orientation
      // and project radially along the existing anchorA->anchorB vector instead of teleporting onto zAxis (#4632).
      if (cm.solverMates.length === 1 && cm.solverMates[0].kind === 'distance') {
        const targetWorld = transformPartAnchor(curAnchor, curPose);
        const movingWorld = transformPartAnchor(nextAnchor, nextLeaf.initialPose);
        const targetDist = cm.solverMates[0].value;
        const delta = sub(movingWorld.origin, targetWorld.origin);
        const curDist = len(delta);
        const shift: Point = Math.abs(curDist - targetDist) <= 1e-9
          ? [0, 0, 0]
          : curDist > 1e-9
            ? scale(delta, (targetDist - curDist) / curDist)
            : scale(targetWorld.zAxis, targetDist);
        poses.set(nextId, {
          position: add(nextLeaf.initialPose.position, shift),
          rotation: nextLeaf.initialPose.rotation,
        });
        seeded.add(nextId);
        queue.push(nextId);
        continue;
      }
      // For undriven free revolute/slider/cylindrical/concentric mates, preserve the user's initial relative spin/offset
      // instead of overwriting with spin=0 / offset=0 (prevents ±90° closed-loop branch flips, #4356).
      const isFreeRevolute = (cm.spec.kind === 'revolute' || cm.spec.kind === 'cylindrical')
        && cm.solverMates.length === 1
        && cm.solverMates[0].kind === 'revolute';
      const isFreeSlider = (cm.spec.kind === 'slider' || cm.spec.kind === 'cylindrical')
        && cm.solverMates.length === 1
        && cm.solverMates[0].kind === 'prismatic';
      const isFreeCylindrical = (cm.spec.kind === 'cylindrical' || cm.spec.kind === 'concentric')
        && cm.solverMates.length === 1
        && cm.solverMates[0].kind === 'concentric';
      if (isFreeRevolute || isFreeSlider || isFreeCylindrical) {
        const targetWorld = transformPartAnchor(curAnchor, curPose);
        const movingWorld = transformPartAnchor(nextAnchor, nextLeaf.initialPose);
        if (isFreeRevolute || isFreeCylindrical) {
          const xProj = sub(movingWorld.xAxis, scale(targetWorld.zAxis, dot(movingWorld.xAxis, targetWorld.zAxis)));
          if (len(xProj) > 1e-6) {
            seedSpin = Math.atan2(dot(xProj, targetWorld.yAxis), dot(xProj, targetWorld.xAxis)) * (180 / Math.PI);
          }
        }
        if (isFreeSlider || isFreeCylindrical) {
          seedOffset = dot(sub(movingWorld.origin, targetWorld.origin), targetWorld.zAxis);
        }
      }
      try {
        const placed = placeByAnchor(movingPart, '__b', curPose, fixedPart, '__a', {
          orientation: cm.seedOrientation,
          offset: seedOffset,
          spinDeg: seedSpin,
          lateralOffset: forward ? cm.seedLateralMm : [-cm.seedLateralMm[0], -cm.seedLateralMm[1]],
        });
        poses.set(nextId, placed.pose);
        seeded.add(nextId);
        queue.push(nextId);
      } catch {
        // Fallback to user-supplied initial pose
      }
    }
  }
  return poses;
}

/** Measure exact geometric linear (mm) and angular (rad) residuals across all compiled mates. */
function measureGeometricResiduals(
  compiledMates: readonly CompiledMate[],
  poseById: ReadonlyMap<string, RigidPose3D>,
): { readonly residualMm: number; readonly residualRad: number } {
  let maxMm = 0;
  let maxRad = 0;

  const angleBetween = (u: Point, v: Point, orient: 'aligned' | 'opposed' | 'any'): number => {
    const d = dot(unit(u), unit(v));
    if (orient === 'aligned') return Math.acos(Math.max(-1, Math.min(1, d)));
    if (orient === 'opposed') return Math.acos(Math.max(-1, Math.min(1, -d)));
    return Math.acos(Math.max(-1, Math.min(1, Math.abs(d))));
  };

  for (const cm of compiledMates) {
    const pA = poseById.get(cm.bodyA)!;
    const pB = poseById.get(cm.bodyB)!;

    for (const sm of cm.solverMates) {
      const mPA = poseById.get(sm.bodyA) ?? pA;
      const mPB = poseById.get(sm.bodyB) ?? pB;
      if (sm.kind === 'fixed-transform') {
        const expected = composePoses(mPA, {
          position: sm.relativePosition,
          rotation: sm.relativeRotation ?? IDENTITY_QUAT4,
        });
        maxMm = Math.max(maxMm, len(sub(mPB.position, expected.position)));
        const qDot = Math.abs(
          mPB.rotation[0] * expected.rotation[0] +
          mPB.rotation[1] * expected.rotation[1] +
          mPB.rotation[2] * expected.rotation[2] +
          mPB.rotation[3] * expected.rotation[3],
        );
        maxRad = Math.max(maxRad, 2 * Math.acos(Math.max(-1, Math.min(1, qDot))));
      } else if (sm.kind === 'coincident-point') {
        const ptA = transformPointByPose(mPA, sm.pointA);
        const ptB = transformPointByPose(mPB, sm.pointB);
        maxMm = Math.max(maxMm, len(sub(ptB, ptA)));
      } else if (sm.kind === 'coincident-plane') {
        const ptA = transformPointByPose(mPA, sm.pointA);
        const nA = transformDirByPose(mPA, sm.normalA);
        const ptB = transformPointByPose(mPB, sm.pointB);
        const nB = transformDirByPose(mPB, sm.normalB);
        const planeGap = Math.abs(dot(sub(ptB, ptA), nA) - (sm.offset ?? 0));
        maxMm = Math.max(maxMm, planeGap);
        maxRad = Math.max(maxRad, angleBetween(nA, nB, sm.orientation === 'aligned' ? 'aligned' : 'opposed'));
      } else if (sm.kind === 'point-on-plane') {
        const ptA = transformPointByPose(mPA, sm.pointA);
        const nA = transformDirByPose(mPA, sm.normalA);
        const ptB = transformPointByPose(mPB, sm.pointB);
        maxMm = Math.max(maxMm, Math.abs(dot(sub(ptB, ptA), nA) - (sm.offset ?? 0)));
      } else if (sm.kind === 'line-distance') {
        const oA = transformPointByPose(mPA, sm.originA);
        const aA = transformDirByPose(mPA, sm.axisA);
        const ptB = transformPointByPose(mPB, sm.pointB);
        const diff = sub(ptB, oA);
        const radial = sub(diff, scale(aA, dot(diff, aA)));
        maxMm = Math.max(maxMm, Math.abs(len(radial) - sm.value));
      } else if (sm.kind === 'concentric') {
        const oA = transformPointByPose(mPA, sm.originA);
        const aA = transformDirByPose(mPA, sm.axisA);
        const oB = transformPointByPose(mPB, sm.originB);
        const aB = transformDirByPose(mPB, sm.axisB);
        const diff = sub(oB, oA);
        const radial = sub(diff, scale(aA, dot(diff, aA)));
        maxMm = Math.max(maxMm, len(radial));
        maxRad = Math.max(maxRad, angleBetween(aA, aB, sm.orientation === 'aligned' ? 'aligned' : sm.orientation === 'anti-aligned' ? 'opposed' : 'any'));
      } else if (sm.kind === 'distance') {
        const ptA = transformPointByPose(mPA, sm.pointA);
        const ptB = transformPointByPose(mPB, sm.pointB);
        maxMm = Math.max(maxMm, Math.abs(len(sub(ptB, ptA)) - sm.value));
      } else if (sm.kind === 'parallel') {
        const aA = transformDirByPose(mPA, sm.axisA);
        const aB = transformDirByPose(mPB, sm.axisB);
        maxRad = Math.max(maxRad, angleBetween(aA, aB, sm.orientation === 'aligned' ? 'aligned' : sm.orientation === 'anti-aligned' ? 'opposed' : 'any'));
      } else if (sm.kind === 'perpendicular') {
        const aA = transformDirByPose(mPA, sm.axisA);
        const aB = transformDirByPose(mPB, sm.axisB);
        const ang = Math.acos(Math.max(-1, Math.min(1, dot(unit(aA), unit(aB)))));
        maxRad = Math.max(maxRad, Math.abs(0.5 * Math.PI - ang));
      } else if (sm.kind === 'angle') {
        const aA = transformDirByPose(mPA, sm.axisA);
        const aB = transformDirByPose(mPB, sm.axisB);
        const ang = Math.acos(Math.max(-1, Math.min(1, dot(unit(aA), unit(aB)))));
        maxRad = Math.max(maxRad, Math.abs(ang - sm.value));
      } else if (sm.kind === 'revolute') {
        const oA = transformPointByPose(mPA, sm.originA);
        const aA = transformDirByPose(mPA, sm.axisA);
        const oB = transformPointByPose(mPB, sm.originB);
        const aB = transformDirByPose(mPB, sm.axisB);
        maxMm = Math.max(maxMm, len(sub(oB, oA)));
        maxRad = Math.max(maxRad, angleBetween(aA, aB, sm.orientation === 'aligned' ? 'aligned' : 'opposed'));
      } else if (sm.kind === 'prismatic') {
        const oA = transformPointByPose(mPA, sm.originA);
        const aA = transformDirByPose(mPA, sm.axisA);
        const oB = transformPointByPose(mPB, sm.originB);
        const aB = transformDirByPose(mPB, sm.axisB);
        const diff = sub(oB, oA);
        const radial = sub(diff, scale(aA, dot(diff, aA)));
        maxMm = Math.max(maxMm, len(radial));
        maxRad = Math.max(maxRad, angleBetween(aA, aB, sm.orientation === 'aligned' ? 'aligned' : 'opposed'));
        const rA = transformDirByPose(mPA, sm.refA);
        const rB = transformDirByPose(mPB, sm.refB);
        const perp = cross(aA, rA);
        const perpUnit = len(perp) > 1e-12 ? unit(perp) : Math.abs(dot(aA, FALLBACK_X)) < 0.9 ? unit(cross(aA, FALLBACK_X)) : unit(cross(aA, FALLBACK_Y));
        maxRad = Math.max(maxRad, Math.asin(Math.min(1, Math.abs(dot(rB, perpUnit)))));
      }
    }
  }
  return { residualMm: maxMm, residualRad: maxRad };
}

/**
 * Solve a parametric CAD assembly on `SE(3)`, supporting all 6 core mechanical mates,
 * nested subassemblies, kinematic drives (`drives: { [mateId]: value }`), and limit diagnostics.
 */
export function solveAssembly(
  assembly: AssemblyLike,
  options: AssemblySolveOptions = {},
): AssemblySolveResult {
  const flattened = flattenAssembly(assembly);
  const leafById = new Map(flattened.leaves.map(l => [l.id, l]));
  const drives = options.drives ?? {};
  const clampLimits = options.clampLimits === true;
  const limitViolations: AssemblyLimitViolation[] = [];
  const couplerProp = propagateKinematicCouplers(flattened.mates, drives, { clampLimits, limitViolations });
  const effectiveDrives = couplerProp.effectiveDrives;

  const compiledMates: CompiledMate[] = [];
  for (let idx = 0; idx < flattened.mates.length; idx++) {
    const mate = flattened.mates[idx];
    if (kmc_isCouplerOnlyMate(mate)) continue;
    if (mate.kind === 'linear-spring-damper') {
      if (
        !Number.isFinite(mate.stiffnessNPerMm) || mate.stiffnessNPerMm < 0
        || !Number.isFinite(mate.dampingNsPerMm) || mate.dampingNsPerMm < 0
        || !Number.isFinite(mate.preloadN) || mate.preloadN < 0
        || !Number.isFinite(mate.freeLengthMm) || mate.freeLengthMm < 0
      ) {
        throw new CadAssemblyError(
          CadAssemblyDiagnosticCode.INPUT,
          `linear-spring-damper mate "${mate.id}" requires finite non-negative stiffnessNPerMm, dampingNsPerMm, preloadN, and freeLengthMm`,
        );
      }
      if (
        (mate.minLengthMm !== undefined && !Number.isFinite(mate.minLengthMm))
        || (mate.maxLengthMm !== undefined && !Number.isFinite(mate.maxLengthMm))
        || (mate.minLengthMm !== undefined && mate.maxLengthMm !== undefined && mate.minLengthMm > mate.maxLengthMm)
      ) {
        throw new CadAssemblyError(
          CadAssemblyDiagnosticCode.INPUT,
          `linear-spring-damper mate "${mate.id}" has invalid length limits`,
        );
      }
      const bodyA = resolvePartId(mate.targetA.part, leafById, flattened.subassemblyRepresentative, flattened.occurrenceAliases, mate.id);
      const bodyB = resolvePartId(mate.targetB.part, leafById, flattened.subassemblyRepresentative, flattened.occurrenceAliases, mate.id);
      if (bodyA === bodyB) {
        throw new CadAssemblyError(CadAssemblyDiagnosticCode.HIERARCHY, `mate "${mate.id}" cannot constrain part "${bodyA}" to itself`);
      }
      // Force-only dynamic element: no kinematic constraint added to SE(3) solver.
      continue;
    }
    if (mate.kind === 'torsional-spring-damper') {
      if (
        !Number.isFinite(mate.stiffnessNmmPerRad) || mate.stiffnessNmmPerRad < 0
        || !Number.isFinite(mate.dampingNmmSPerRad) || mate.dampingNmmSPerRad < 0
        || !Number.isFinite(mate.preloadNmm) || mate.preloadNmm < 0
        || !Number.isFinite(mate.freeAngleDeg)
      ) {
        throw new CadAssemblyError(
          CadAssemblyDiagnosticCode.INPUT,
          `torsional-spring-damper mate "${mate.id}" requires finite non-negative stiffnessNmmPerRad, dampingNmmSPerRad, preloadNmm, and finite freeAngleDeg`,
        );
      }
      if (
        (mate.minAngleDeg !== undefined && !Number.isFinite(mate.minAngleDeg))
        || (mate.maxAngleDeg !== undefined && !Number.isFinite(mate.maxAngleDeg))
        || (mate.minAngleDeg !== undefined && mate.maxAngleDeg !== undefined && mate.minAngleDeg > mate.maxAngleDeg)
      ) {
        throw new CadAssemblyError(
          CadAssemblyDiagnosticCode.INPUT,
          `torsional-spring-damper mate "${mate.id}" has invalid angle limits`,
        );
      }
      const bodyA = resolvePartId(mate.targetA.part, leafById, flattened.subassemblyRepresentative, flattened.occurrenceAliases, mate.id);
      const bodyB = resolvePartId(mate.targetB.part, leafById, flattened.subassemblyRepresentative, flattened.occurrenceAliases, mate.id);
      if (bodyA === bodyB) {
        throw new CadAssemblyError(CadAssemblyDiagnosticCode.HIERARCHY, `mate "${mate.id}" cannot constrain part "${bodyA}" to itself`);
      }
      // Force-only dynamic element: no kinematic constraint added to SE(3) solver.
      continue;
    }
    if (mate.kind === 'width') {
      const bodyA = resolvePartId(mate.widthTargets[0].part, leafById, flattened.subassemblyRepresentative, flattened.occurrenceAliases, mate.id);
      const bodyA2 = resolvePartId(mate.widthTargets[1].part, leafById, flattened.subassemblyRepresentative, flattened.occurrenceAliases, mate.id);
      const bodyB = resolvePartId(mate.tabTargets[0].part, leafById, flattened.subassemblyRepresentative, flattened.occurrenceAliases, mate.id);
      const bodyB2 = resolvePartId(mate.tabTargets[1].part, leafById, flattened.subassemblyRepresentative, flattened.occurrenceAliases, mate.id);
      if (bodyA !== bodyA2 || bodyB !== bodyB2) {
        throw new CadAssemblyError(CadAssemblyDiagnosticCode.HIERARCHY, `width mate "${mate.id}" widthTargets must belong to one part and tabTargets to one part`);
      }
      if (bodyA === bodyB) {
        throw new CadAssemblyError(CadAssemblyDiagnosticCode.HIERARCHY, `mate "${mate.id}" cannot constrain part "${bodyA}" to itself`);
      }
      const leafA = leafById.get(bodyA)!;
      const leafB = leafById.get(bodyB)!;
      const w0 = resolveTargetAnchor(mate.widthTargets[0], leafA, `__m${idx}_w0`);
      const w1 = resolveTargetAnchor(mate.widthTargets[1], leafA, `__m${idx}_w1`);
      const t0 = resolveTargetAnchor(mate.tabTargets[0], leafB, `__m${idx}_t0`);
      const t1 = resolveTargetAnchor(mate.tabTargets[1], leafB, `__m${idx}_t1`);
      const anchorA = kmc_buildMidplaneAnchor(w0, w1, `__m${idx}_wa`, mate.offsetMm ?? 0, mate.mode ?? 'centered', mate.percent ?? 0.5);
      const anchorB = kmc_buildMidplaneAnchor(t0, t1, `__m${idx}_tb`, 0, 'centered', 0.5);
      compiledMates.push(compileMate(mate, bodyA, bodyB, leafA, leafB, anchorA, anchorB, effectiveDrives, clampLimits, limitViolations));
      continue;
    }
    if (mate.kind === 'slot') {
      const bodyA = resolvePartId(mate.slotTarget.part, leafById, flattened.subassemblyRepresentative, flattened.occurrenceAliases, mate.id);
      const bodyB = resolvePartId(mate.followerTarget.part, leafById, flattened.subassemblyRepresentative, flattened.occurrenceAliases, mate.id);
      if (bodyA === bodyB) {
        throw new CadAssemblyError(CadAssemblyDiagnosticCode.HIERARCHY, `mate "${mate.id}" cannot constrain part "${bodyA}" to itself`);
      }
      const leafA = leafById.get(bodyA)!;
      const leafB = leafById.get(bodyB)!;
      const anchorA = resolveTargetAnchor(mate.slotTarget, leafA, `__m${idx}_sa`);
      const anchorB = resolveTargetAnchor(mate.followerTarget, leafB, `__m${idx}_sb`);
      compiledMates.push(compileMate(mate, bodyA, bodyB, leafA, leafB, anchorA, anchorB, effectiveDrives, clampLimits, limitViolations));
      continue;
    }
    if (mate.kind === 'path') {
      const pTarget = mate.pathTarget ?? mate.targetA;
      const fTarget = mate.followerTarget ?? mate.targetB;
      if (!pTarget || !fTarget) {
        throw new CadAssemblyError(CadAssemblyDiagnosticCode.INPUT, `path mate "${mate.id}" requires pathTarget/followerTarget (or targetA/targetB)`);
      }
      const bodyA = resolvePartId(pTarget.part, leafById, flattened.subassemblyRepresentative, flattened.occurrenceAliases, mate.id);
      const bodyB = resolvePartId(fTarget.part, leafById, flattened.subassemblyRepresentative, flattened.occurrenceAliases, mate.id);
      if (bodyA === bodyB) {
        throw new CadAssemblyError(CadAssemblyDiagnosticCode.HIERARCHY, `mate "${mate.id}" cannot constrain part "${bodyA}" to itself`);
      }
      const leafA = leafById.get(bodyA)!;
      const leafB = leafById.get(bodyB)!;
      const anchorA = resolveTargetAnchor(pTarget, leafA, `__m${idx}_pa`);
      const anchorB = resolveTargetAnchor(fTarget, leafB, `__m${idx}_pb`);
      compiledMates.push(compileMate(mate, bodyA, bodyB, leafA, leafB, anchorA, anchorB, effectiveDrives, clampLimits, limitViolations));
      continue;
    }
    const tA = (mate as { readonly targetA?: AssemblyMateTarget }).targetA;
    const tB = (mate as { readonly targetB?: AssemblyMateTarget }).targetB;
    if (!tA || !tB) {
      throw new CadAssemblyError(CadAssemblyDiagnosticCode.INPUT, `mate "${mate.id}" (${mate.kind}) requires targetA and targetB when not coupling two existing mates`);
    }
    const bodyA = resolvePartId(tA.part, leafById, flattened.subassemblyRepresentative, flattened.occurrenceAliases, mate.id);
    const bodyB = resolvePartId(tB.part, leafById, flattened.subassemblyRepresentative, flattened.occurrenceAliases, mate.id);
    if (bodyA === bodyB) {
      throw new CadAssemblyError(CadAssemblyDiagnosticCode.HIERARCHY, `mate "${mate.id}" cannot constrain part "${bodyA}" to itself`);
    }
    const leafA = leafById.get(bodyA)!;
    const leafB = leafById.get(bodyB)!;
    const anchorA = resolveTargetAnchor(tA, leafA, `__m${idx}_a`);
    const anchorB = resolveTargetAnchor(tB, leafB, `__m${idx}_b`);
    compiledMates.push(compileMate(mate, bodyA, bodyB, leafA, leafB, anchorA, anchorB, effectiveDrives, clampLimits, limitViolations));
  }

  const seededPoses = seedInitialPoses(flattened.leaves, compiledMates);
  const solverMates: AssemblyMate3D[] = compiledMates.flatMap(cm => cm.solverMates);

  // Partition bodies into mate-participating vs unmated leaves: unmated bodies have zero
  // constraint coupling, so excluding them from the dense SE(3) Jacobian avoids O(N^3) blowup
  // on 500+ occurrence industrial assemblies while preserving exact poses, DOF, and diagnostics.
  const matedBodyIds = new Set<string>();
  for (const cm of compiledMates) {
    matedBodyIds.add(cm.bodyA);
    matedBodyIds.add(cm.bodyB);
  }
  const activeSolverBodies: AssemblyBody3D[] = [];
  const unmatedBodyById = new Map<string, SolvedAssemblyBody3D>();
  const unmatedFreeIds: string[] = [];
  for (const leaf of flattened.leaves) {
    const pose = seededPoses.get(leaf.id) ?? leaf.initialPose;
    const body: SolvedAssemblyBody3D = {
      id: leaf.id,
      position: pose.position,
      rotation: pose.rotation,
      fixed: leaf.fixed,
    };
    if (matedBodyIds.has(leaf.id)) {
      activeSolverBodies.push(body);
    } else {
      unmatedBodyById.set(leaf.id, body);
      if (!leaf.fixed) unmatedFreeIds.push(leaf.id);
    }
  }

  const activeDetail: AssemblySolveResult3D = activeSolverBodies.length > 0
    ? solveAssemblyMates3D(
      { bodies: activeSolverBodies, mates: solverMates },
      {
        tolerance: options.tolerance ?? 1e-7,
        maxIterations: options.maxIterations ?? 120,
      },
    )
    : {
      converged: true,
      status: unmatedFreeIds.length > 0 ? 'under-constrained' : 'fully-constrained',
      bodies: [],
      dof: 0,
      rank: 0,
      unknownCount: 0,
      componentCount: 0,
      iterations: 0,
      maxResidual: 0,
      residuals: [],
      redundantMateIds: [],
      conflictingMateIds: [],
      underConstrainedBodyIds: [],
    };

  const totalDof = activeDetail.dof + unmatedFreeIds.length * 6;
  const allUnderConstrained = unmatedFreeIds.length > 0
    ? [...activeDetail.underConstrainedBodyIds, ...unmatedFreeIds]
    : activeDetail.underConstrainedBodyIds;
  const combinedStatus: AssemblySolveResult['status'] =
    activeDetail.status === 'fully-constrained' && unmatedFreeIds.length > 0
      ? 'under-constrained'
      : activeDetail.status;
  const activeSolvedById = new Map(activeDetail.bodies.map(b => [b.id, b]));
  const combinedBodies: SolvedAssemblyBody3D[] = flattened.leaves.map(
    leaf => activeSolvedById.get(leaf.id) ?? unmatedBodyById.get(leaf.id)!,
  );
  const solverDetail: AssemblySolveResult3D = {
    ...activeDetail,
    status: combinedStatus,
    dof: totalDof,
    unknownCount: activeDetail.unknownCount + unmatedFreeIds.length * 6,
    componentCount: activeDetail.componentCount + unmatedBodyById.size,
    bodies: combinedBodies,
    underConstrainedBodyIds: allUnderConstrained,
  };

  const poseById = new Map<string, RigidPose3D>();
  const posesRecord: Record<string, RigidPose3D> = {};
  const transformsRecord: Record<string, Matrix4> = {};
  const resolvedBodies: ResolvedAssemblyBody[] = [];
  const solvedAnchoredInstances: SolvedAnchoredInstance[] = [];

  const solvedBodyById = new Map(solverDetail.bodies.map(b => [b.id, b]));
  for (const leaf of flattened.leaves) {
    const sb = solvedBodyById.get(leaf.id)!;
    const pose: RigidPose3D = { position: sb.position, rotation: sb.rotation };
    const mat4 = poseToMatrix4Tuple(pose);
    poseById.set(leaf.id, pose);
    posesRecord[leaf.id] = pose;
    transformsRecord[leaf.id] = mat4;

    const worldBrep = transformBrep(leaf.brep, {
      matrix: quatToMat3(pose.rotation),
      offset: pose.position,
    });
    const bounds = brepEnclosingBounds(worldBrep);
    const worldAnchors: Record<string, PartAnchor3D> = {};
    for (const [aName, aVal] of Object.entries(leaf.anchors)) {
      worldAnchors[aName] = transformPartAnchor(aVal, pose);
    }

    resolvedBodies.push({
      id: leaf.id,
      name: leaf.name,
      partNumber: leaf.partNumber,
      parentPath: leaf.parentPath,
      level: leaf.level,
      material: leaf.material,
      density: leaf.density,
      fixed: sb.fixed,
      pose,
      transform: mat4,
      brep: worldBrep,
      localBrep: leaf.brep,
      bounds,
      worldAnchors,
      metadata: leaf.metadata,
    });

    solvedAnchoredInstances.push({
      id: leaf.id,
      partId: leaf.partNumber,
      pose,
      fixed: sb.fixed,
      brep: worldBrep,
      worldAnchors,
    });
  }

  const geoRes = measureGeometricResiduals(compiledMates, poseById);
  const residualMm = Math.max(geoRes.residualMm, couplerProp.couplerResidualMm);
  const residualRad = Math.max(geoRes.residualRad, couplerProp.couplerResidualRad);
  const conflictingMates = couplerProp.conflictingCouplers.length > 0
    ? [...solverDetail.conflictingMateIds, ...couplerProp.conflictingCouplers]
    : solverDetail.conflictingMateIds;
  const solvedAnchored: SolvedAnchoredAssembly = {
    solve: solverDetail,
    instances: solvedAnchoredInstances,
    interference: null,
  };

  const tol = options.tolerance ?? 1e-7;
  const ok = solverDetail.converged
    && couplerProp.conflictingCouplers.length === 0
    && residualMm <= Math.max(tol * 100, 1e-4)
    && residualRad <= Math.max(tol * 100, 1e-4);

  return {
    ok,
    status: couplerProp.conflictingCouplers.length > 0 ? 'over-constrained' : solverDetail.status,
    transforms: transformsRecord,
    poses: posesRecord,
    residualMm,
    residualRad,
    degreesOfFreedom: solverDetail.dof,
    overConstrainedMates: solverDetail.redundantMateIds,
    conflictingMates,
    underConstrainedParts: solverDetail.underConstrainedBodyIds,
    limitViolations,
    couplerRecords: couplerProp.couplerRecords,
    resolvedBodies,
    solverDetail,
    solvedAnchored,
    assembly,
  };
}
