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
  flattenAssembly,
  mat3ToQuat,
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
}

function compileMate(
  mate: AssemblyMate,
  bodyA: string,
  bodyB: string,
  anchorA: PartAnchor3D,
  anchorB: PartAnchor3D,
  drives: Readonly<Record<string, number>>,
  clampLimits: boolean,
  limitViolations: AssemblyLimitViolation[],
): CompiledMate {
  const driveVal = Object.prototype.hasOwnProperty.call(drives, mate.id) ? drives[mate.id] : undefined;

  switch (mate.kind) {
    case 'rigid': {
      const orientation: AnchorMateOrientation = mate.orientation ?? 'opposed';
      const offsetMm = mate.offsetMm ?? 0;
      const spinDeg = mate.spinDeg ?? 0;
      const lateralMm: readonly [number, number] = mate.lateralOffsetMm ?? [0, 0];
      const rel = relativePoseFromFrames(anchorA, anchorB, orientation, offsetMm, spinDeg, lateralMm);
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

    case 'cam-follower': {
      const orientation: AnchorMateOrientation = mate.orientation ?? 'aligned';
      const camAngle = Object.prototype.hasOwnProperty.call(drives, mate.camMateId) ? drives[mate.camMateId] : 0;
      const lift = (mate.baseOffsetMm ?? 0) + (mate.scaleFactor ?? 1) * evaluateCamLiftMm(mate.profile, camAngle + (mate.phaseOffsetDeg ?? 0));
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
      // For pure Euclidean point-distance mates (spherical DOF), preserve the user's initial orientation
      // and project radially along the existing anchorA->anchorB vector instead of teleporting onto zAxis (#4632).
      if (cm.spec.kind === 'distance' && (cm.spec.mode ?? 'planar') === 'point') {
        const targetWorld = transformPartAnchor(curAnchor, curPose);
        const movingWorld = transformPartAnchor(nextAnchor, nextLeaf.initialPose);
        const targetDist = cm.solverMates[0]?.kind === 'distance'
          ? cm.solverMates[0].value
          : Math.abs(seedOffset);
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
      // For undriven free revolute/slider mates, preserve the user's initial relative spin/offset
      // instead of overwriting with spin=0 / offset=0 (prevents ±90° closed-loop branch flips, #4356).
      const isFreeRevolute = cm.spec.kind === 'revolute'
        && cm.solverMates.length === 1
        && cm.solverMates[0].kind === 'revolute';
      const isFreeSlider = cm.spec.kind === 'slider'
        && cm.solverMates.length === 1
        && cm.solverMates[0].kind === 'prismatic';
      if (isFreeRevolute || isFreeSlider) {
        const targetWorld = transformPartAnchor(curAnchor, curPose);
        const movingWorld = transformPartAnchor(nextAnchor, nextLeaf.initialPose);
        if (isFreeRevolute) {
          const xProj = sub(movingWorld.xAxis, scale(targetWorld.zAxis, dot(movingWorld.xAxis, targetWorld.zAxis)));
          if (len(xProj) > 1e-6) {
            seedSpin = Math.atan2(dot(xProj, targetWorld.yAxis), dot(xProj, targetWorld.xAxis)) * (180 / Math.PI);
          }
        } else if (isFreeSlider) {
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
    const wA = transformPartAnchor(cm.anchorA, pA);
    const wB = transformPartAnchor(cm.anchorB, pB);

    for (const sm of cm.solverMates) {
      if (sm.kind === 'fixed-transform') {
        const targetOrigin = add(
          add(wA.origin, scale(wA.zAxis, cm.seedOffsetMm)),
          add(scale(wA.xAxis, cm.seedLateralMm[0]), scale(wA.yAxis, cm.seedLateralMm[1])),
        );
        maxMm = Math.max(maxMm, len(sub(wB.origin, targetOrigin)));
        maxRad = Math.max(maxRad, angleBetween(wA.zAxis, wB.zAxis, cm.seedOrientation));
        const rad = cm.seedSpinDeg * DEG2RAD;
        const expectedX = add(scale(wA.xAxis, Math.cos(rad)), scale(wA.yAxis, Math.sin(rad)));
        maxRad = Math.max(maxRad, angleBetween(expectedX, wB.xAxis, 'aligned'));
      } else if (sm.kind === 'coincident-plane') {
        const ptA = transformPointByPose(pA, sm.pointA);
        const nA = transformDirByPose(pA, sm.normalA);
        const ptB = transformPointByPose(pB, sm.pointB);
        const nB = transformDirByPose(pB, sm.normalB);
        const planeGap = Math.abs(dot(sub(ptB, ptA), nA) - (sm.offset ?? 0));
        maxMm = Math.max(maxMm, planeGap);
        maxRad = Math.max(maxRad, angleBetween(nA, nB, sm.orientation === 'aligned' ? 'aligned' : 'opposed'));
      } else if (sm.kind === 'concentric') {
        const oA = transformPointByPose(pA, sm.originA);
        const aA = transformDirByPose(pA, sm.axisA);
        const oB = transformPointByPose(pB, sm.originB);
        const aB = transformDirByPose(pB, sm.axisB);
        const diff = sub(oB, oA);
        const radial = sub(diff, scale(aA, dot(diff, aA)));
        maxMm = Math.max(maxMm, len(radial));
        maxRad = Math.max(maxRad, angleBetween(aA, aB, sm.orientation === 'aligned' ? 'aligned' : sm.orientation === 'anti-aligned' ? 'opposed' : 'any'));
      } else if (sm.kind === 'distance') {
        const ptA = transformPointByPose(pA, sm.pointA);
        const ptB = transformPointByPose(pB, sm.pointB);
        maxMm = Math.max(maxMm, Math.abs(len(sub(ptB, ptA)) - sm.value));
      } else if (sm.kind === 'revolute') {
        const oA = transformPointByPose(pA, sm.originA);
        const aA = transformDirByPose(pA, sm.axisA);
        const oB = transformPointByPose(pB, sm.originB);
        const aB = transformDirByPose(pB, sm.axisB);
        maxMm = Math.max(maxMm, len(sub(oB, oA)));
        maxRad = Math.max(maxRad, angleBetween(aA, aB, sm.orientation === 'aligned' ? 'aligned' : 'opposed'));
      } else if (sm.kind === 'prismatic') {
        const oA = transformPointByPose(pA, sm.originA);
        const aA = transformDirByPose(pA, sm.axisA);
        const oB = transformPointByPose(pB, sm.originB);
        const aB = transformDirByPose(pB, sm.axisB);
        const diff = sub(oB, oA);
        const radial = sub(diff, scale(aA, dot(diff, aA)));
        maxMm = Math.max(maxMm, len(radial));
        maxRad = Math.max(maxRad, angleBetween(aA, aB, sm.orientation === 'aligned' ? 'aligned' : 'opposed'));
        const rA = transformDirByPose(pA, sm.refA);
        const rB = transformDirByPose(pB, sm.refB);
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
      compiledMates.push(compileMate(mate, bodyA, bodyB, anchorA, anchorB, effectiveDrives, clampLimits, limitViolations));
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
      compiledMates.push(compileMate(mate, bodyA, bodyB, anchorA, anchorB, effectiveDrives, clampLimits, limitViolations));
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
    compiledMates.push(compileMate(mate, bodyA, bodyB, anchorA, anchorB, effectiveDrives, clampLimits, limitViolations));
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
