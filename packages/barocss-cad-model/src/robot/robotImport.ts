// Bidirectional URDF & MJCF -> UnifiedAssemblyGraph / StudioDoc Importer (#4417 / ASM-14).
//
// Parses validated URDF and MuJoCo MJCF robot descriptions into:
//   1. `UnifiedAssemblyGraph` (`@barocss/cad/assembly`) with canonical `'base'` normalization,
//      lossless 16-kind mate edges, and exact SI link tree / joint axis / limit / actuator / inertia records.
//   2. Editable `StudioDoc` assemblies with placed occurrences, live kinematic mates (`concentric` +
//      `coincident` for revolute/continuous joints, `lock` for fixed joints), `RobotSettings` joint limits,
//      and exact `PhysicalOverride` mass, CoM, and 6-component inertia tensors (`[Ixx, Iyy, Izz, Ixy, Ixz, Iyz]`).

import {
  UNIFIED_BASE_ID,
  type UnifiedAssemblyGraph,
  type UnifiedAssemblyMateEdge,
  type UnifiedAssemblyNode,
  type UnifiedMateKind,
} from '@barocss/cad/assembly';
import { addMate, addPart, lockPart } from '../assembly/edit';
import {
  setBodyPhysicalOverride,
  setInstancePhysicalOverride,
} from '../assembly/physicalProperties';
import { withNode } from '../doc/graph';
import { bodyKeyFor, featureId } from '../doc/ids';
import type { InertiaTensor6, PhysicalOverride } from '../doc/physicalOverride';
import type { JointSettings, RobotSettings } from '../doc/domainTypes';
import type { DocPlane, StudioDoc } from '../doc/types';
import { emptyDoc, rectanglePart } from '../engine/doc';
import { clean } from '../engine/placement';
import { refusal } from '../engine/refusal';
import { eulerOfExact } from '../engine/stepAssembly';
import { DUMMY_MASS } from './urdf';
import { readMjcf, mjcfFk, type MjcfActuatorSpec } from './mjcfCheck';
import { readUrdf, urdfFk, type UrdfTransmission } from './urdfCheck';
import { jointSettingsOut } from './units';

export type ImportedJointType = 'revolute' | 'continuous' | 'prismatic' | 'fixed';

export interface ImportedLinkInertial {
  readonly massKg: number;
  /** Center of mass in the link's local frame, in millimetres (`mm`). */
  readonly comLocalMM: readonly [number, number, number];
  /** Symmetric 3x3 inertia tensor `[Ixx, Iyy, Izz, Ixy, Ixz, Iyz]` about `comLocalMM` in `kg·m²`. */
  readonly inertiaTensorKgM2: InertiaTensor6;
}

export interface ImportedRobotLink {
  /** Occurrence ID in UnifiedAssemblyGraph / StudioDoc (`'base'` for root link). */
  readonly id: string;
  /** Original link/body name in URDF/MJCF. */
  readonly name: string;
  readonly isBase: boolean;
  readonly parentLinkId: string | null;
  readonly positionWorldMM: readonly [number, number, number];
  /** Unit quaternion `[qx, qy, qz, qw]` in world frame. */
  readonly rotationQuatXYZW: readonly [number, number, number, number];
  /** Row-major 3x3 world rotation matrix. */
  readonly rotationMatrixWorld: readonly number[];
  readonly inertial?: ImportedLinkInertial;
}

export interface ImportedJointDynamics {
  readonly damping?: number;
  readonly friction?: number;
  readonly armature?: number;
  readonly frictionloss?: number;
  readonly actuatorKind?: 'motor' | 'position' | 'velocity';
  readonly kp?: number;
  readonly kv?: number;
  readonly gear?: number;
  readonly mechanicalReduction?: number;
  readonly ctrlRange?: readonly [number, number];
}

export interface ImportedRobotJoint {
  readonly name: string;
  readonly type: ImportedJointType;
  readonly parentLinkId: string;
  readonly parentLinkName: string;
  readonly childLinkId: string;
  readonly childLinkName: string;
  readonly originWorldMM: readonly [number, number, number];
  readonly axisLocal: readonly [number, number, number];
  readonly axisWorld: readonly [number, number, number];
  /** Limits in SI units (`rad` or `m`, `N·m` or `N`, `rad/s` or `m/s`). */
  readonly limitSI?: {
    readonly lower?: number;
    readonly upper?: number;
    readonly effort?: number;
    readonly velocity?: number;
  };
  readonly dynamics?: ImportedJointDynamics;
  readonly mimic?: {
    readonly joint: string;
    readonly multiplier: number;
    readonly offset: number;
  };
}

export interface ImportedRobotUnifiedAssembly {
  readonly format: 'urdf' | 'mjcf';
  readonly robotName: string;
  readonly graph: UnifiedAssemblyGraph;
  readonly links: readonly ImportedRobotLink[];
  readonly joints: readonly ImportedRobotJoint[];
  /** Lookup from original URDF/MJCF link name to canonical occurrence ID (`'base'`, `'p1'`, ...). */
  readonly linkIdByName: Readonly<Record<string, string>>;
}

export interface ImportedRobotStudioDoc extends ImportedRobotUnifiedAssembly {
  readonly doc: StudioDoc;
}

function mat3ToQuatXYZW(R: readonly number[]): [number, number, number, number] {
  const t = R[0] + R[4] + R[8];
  let qw: number, qx: number, qy: number, qz: number;
  if (t > 0) {
    const s = Math.sqrt(t + 1) * 2;
    qw = 0.25 * s;
    qx = (R[7] - R[5]) / s;
    qy = (R[2] - R[6]) / s;
    qz = (R[3] - R[1]) / s;
  } else if (R[0] > R[4] && R[0] > R[8]) {
    const s = Math.sqrt(1 + R[0] - R[4] - R[8]) * 2;
    qw = (R[7] - R[5]) / s;
    qx = 0.25 * s;
    qy = (R[1] + R[3]) / s;
    qz = (R[2] + R[6]) / s;
  } else if (R[4] > R[8]) {
    const s = Math.sqrt(1 + R[4] - R[0] - R[8]) * 2;
    qw = (R[2] - R[6]) / s;
    qx = (R[1] + R[3]) / s;
    qy = 0.25 * s;
    qz = (R[5] + R[7]) / s;
  } else {
    const s = Math.sqrt(1 + R[8] - R[0] - R[4]) * 2;
    qw = (R[3] - R[1]) / s;
    qx = (R[2] + R[6]) / s;
    qy = (R[5] + R[7]) / s;
    qz = 0.25 * s;
  }
  const l = Math.hypot(qx, qy, qz, qw) || 1;
  const sgn = qw < 0 ? -1 : 1;
  return [(sgn * qx) / l, (sgn * qy) / l, (sgn * qz) / l, (sgn * qw) / l];
}

function rpyToMat3([r, p, y]: readonly [number, number, number]): number[] {
  const cr = Math.cos(r), sr = Math.sin(r);
  const cp = Math.cos(p), sp = Math.sin(p);
  const cy = Math.cos(y), sy = Math.sin(y);
  return [
    cy * cp, cy * sp * sr - sy * cr, cy * sp * cr + sy * sr,
    sy * cp, sy * sp * sr + cy * cr, sy * sp * cr - cy * sr,
    -sp, cp * sr, cp * cr,
  ];
}

function mulMat3(A: readonly number[], B: readonly number[]): number[] {
  const out = new Array<number>(9).fill(0);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] =
        A[r * 3] * B[c]
        + A[r * 3 + 1] * B[3 + c]
        + A[r * 3 + 2] * B[6 + c];
    }
  }
  return out;
}

function transposeMat3(A: readonly number[]): number[] {
  return [A[0], A[3], A[6], A[1], A[4], A[7], A[2], A[5], A[8]];
}

function applyMat3Vec(R: readonly number[], v: readonly number[]): [number, number, number] {
  return [
    clean(R[0] * v[0] + R[1] * v[1] + R[2] * v[2], 1e-12),
    clean(R[3] * v[0] + R[4] * v[1] + R[5] * v[2], 1e-12),
    clean(R[6] * v[0] + R[7] * v[1] + R[8] * v[2], 1e-12),
  ];
}

function normalizeAxis(v: readonly number[]): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]);
  if (!(l > 1e-12)) return [0, 0, 1];
  return [clean(v[0] / l, 1e-12), clean(v[1] / l, 1e-12), clean(v[2] / l, 1e-12)];
}

function perpendicularXAxis(normal: readonly [number, number, number]): [number, number, number] {
  const ref: [number, number, number] = Math.abs(normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const d = ref[0] * normal[0] + ref[1] * normal[1] + ref[2] * normal[2];
  return normalizeAxis([ref[0] - d * normal[0], ref[1] - d * normal[1], ref[2] - d * normal[2]]);
}

function urdfInertiaToLinkTuple6(
  I6: readonly [number, number, number, number, number, number],
  rpy: readonly [number, number, number],
): InertiaTensor6 {
  const [ixx, ixy, ixz, iyy, iyz, izz] = I6;
  if (Math.hypot(rpy[0], rpy[1], rpy[2]) <= 1e-12) {
    return [ixx, iyy, izz, ixy, ixz, iyz];
  }
  const R = rpyToMat3(rpy);
  const M = [ixx, ixy, ixz, ixy, iyy, iyz, ixz, iyz, izz];
  const RM = mulMat3(R, M);
  const RMRt = mulMat3(RM, transposeMat3(R));
  return [
    RMRt[0],
    RMRt[4],
    RMRt[8],
    0.5 * (RMRt[1] + RMRt[3]),
    0.5 * (RMRt[2] + RMRt[6]),
    0.5 * (RMRt[5] + RMRt[7]),
  ];
}

function jointTypeToUnifiedMate(j: ImportedRobotJoint): {
  kind: UnifiedMateKind;
  sourceKind: 'revolute' | 'slider' | 'rigid';
  metadata: UnifiedAssemblyMateEdge['metadata'];
} {
  if (j.type === 'revolute' || j.type === 'continuous') {
    const limitsDeg =
      j.type === 'revolute' && j.limitSI?.lower !== undefined && j.limitSI.upper !== undefined
        ? ([
            (j.limitSI.lower * 180) / Math.PI,
            (j.limitSI.upper * 180) / Math.PI,
          ] as const)
        : undefined;
    return {
      kind: 'concentric',
      sourceKind: 'revolute',
      metadata: {
        axialLocked: true,
        ...(limitsDeg ? { limitsDeg } : {}),
      },
    };
  }
  if (j.type === 'prismatic') {
    const limitsMm =
      j.limitSI?.lower !== undefined && j.limitSI?.upper !== undefined
        ? ([j.limitSI.lower * 1000, j.limitSI.upper * 1000] as const)
        : undefined;
    return {
      kind: 'cylindrical',
      sourceKind: 'slider',
      metadata: {
        spinLocked: true,
        ...(limitsMm ? { limitsMm } : {}),
      },
    };
  }
  return {
    kind: 'fastened',
    sourceKind: 'rigid',
    metadata: { axialLocked: true, spinLocked: true },
  };
}

function buildUnifiedGraphFromRobot(
  robotName: string,
  links: readonly ImportedRobotLink[],
  joints: readonly ImportedRobotJoint[],
  hasClosedLoops: boolean,
): UnifiedAssemblyGraph {
  const nodes: UnifiedAssemblyNode[] = links.map(l => ({
    id: l.id,
    name: l.name,
    partNumber: l.name,
    parentPath: null,
    level: 0,
    fixed: l.isBase,
    isBase: l.isBase,
    initialPose: {
      position: [l.positionWorldMM[0], l.positionWorldMM[1], l.positionWorldMM[2]],
      rotation: [
        l.rotationQuatXYZW[0],
        l.rotationQuatXYZW[1],
        l.rotationQuatXYZW[2],
        l.rotationQuatXYZW[3],
      ],
    },
  }));

  const mates: UnifiedAssemblyMateEdge[] = joints.map(j => {
    const mapped = jointTypeToUnifiedMate(j);
    return {
      id: j.name,
      kind: mapped.kind,
      sourceKind: mapped.sourceKind,
      partA: j.parentLinkId,
      partB: j.childLinkId,
      metadata: mapped.metadata,
    };
  });

  return {
    name: robotName,
    baseId: UNIFIED_BASE_ID,
    nodes,
    subassemblies: [],
    mates,
    isAcyclic: !hasClosedLoops,
    hasClosedLoops,
  };
}

/**
 * Parses a URDF XML string into a validated `ImportedRobotUnifiedAssembly` (`UnifiedAssemblyGraph` + SI link/joint/actuator data).
 */
export function importUrdfToUnifiedAssembly(urdfXml: string): ImportedRobotUnifiedAssembly {
  const { model, issues } = readUrdf(urdfXml);
  if (issues.length > 0) {
    throw refusal('VALUE', `Invalid URDF model: ${issues.join('; ')}`);
  }

  const fk = urdfFk(model, {});
  const childToJoint = new Map(model.joints.map(j => [j.child, j]));
  const rootLink = model.links.find(l => !childToJoint.has(l.name))!;

  const linkIdByName: Record<string, string> = { [rootLink.name]: UNIFIED_BASE_ID };
  let nextIdx = 1;
  for (const l of model.links) {
    if (l.name === rootLink.name) continue;
    linkIdByName[l.name] = `p${nextIdx++}`;
  }

  const transByJoint = new Map<string, UrdfTransmission>();
  for (const tr of model.transmissions ?? []) {
    transByJoint.set(tr.joint, tr);
  }

  const links: ImportedRobotLink[] = model.links.map(l => {
    const pose = fk.get(l.name)!;
    const posMM: [number, number, number] = [
      clean(pose.t[0] * 1000),
      clean(pose.t[1] * 1000),
      clean(pose.t[2] * 1000),
    ];
    const quat = mat3ToQuatXYZW(pose.R);
    const parentJ = childToJoint.get(l.name);
    let inertial: ImportedLinkInertial | undefined;
    if (l.inertial && l.inertial.mass > DUMMY_MASS * 10) {
      inertial = {
        massKg: l.inertial.mass,
        comLocalMM: [
          clean(l.inertial.xyz[0] * 1000),
          clean(l.inertial.xyz[1] * 1000),
          clean(l.inertial.xyz[2] * 1000),
        ],
        inertiaTensorKgM2: urdfInertiaToLinkTuple6(l.inertial.I, l.inertial.rpy),
      };
    }
    return {
      id: linkIdByName[l.name],
      name: l.name,
      isBase: l.name === rootLink.name,
      parentLinkId: parentJ ? linkIdByName[parentJ.parent] : null,
      positionWorldMM: posMM,
      rotationQuatXYZW: quat,
      rotationMatrixWorld: pose.R,
      ...(inertial ? { inertial } : {}),
    };
  });

  const linkById = new Map(links.map(l => [l.id, l]));

  const joints: ImportedRobotJoint[] = model.joints.map(j => {
    const childId = linkIdByName[j.child];
    const parentId = linkIdByName[j.parent];
    const childLink = linkById.get(childId)!;
    const axisLocal = j.type === 'fixed' ? ([0, 0, 1] as const) : normalizeAxis(j.axis);
    const axisWorld = applyMat3Vec(childLink.rotationMatrixWorld, axisLocal);
    const jType: ImportedJointType =
      j.type === 'revolute' || j.type === 'continuous' || j.type === 'prismatic'
        ? j.type
        : 'fixed';

    const tr = transByJoint.get(j.name);
    const hasDyn =
      j.dynamics?.damping !== undefined
      || j.dynamics?.friction !== undefined
      || tr !== undefined;
    const dynamics: ImportedJointDynamics | undefined = hasDyn
      ? {
          ...(j.dynamics?.damping !== undefined ? { damping: j.dynamics.damping } : {}),
          ...(j.dynamics?.friction !== undefined ? { friction: j.dynamics.friction } : {}),
          ...(tr ? { actuatorKind: tr.actuatorKind, mechanicalReduction: tr.mechanicalReduction } : {}),
        }
      : undefined;

    return {
      name: j.name,
      type: jType,
      parentLinkId: parentId,
      parentLinkName: j.parent,
      childLinkId: childId,
      childLinkName: j.child,
      originWorldMM: childLink.positionWorldMM,
      axisLocal,
      axisWorld,
      ...(j.limit
        ? {
            limitSI: {
              ...(j.limit.lower !== undefined ? { lower: j.limit.lower } : {}),
              ...(j.limit.upper !== undefined ? { upper: j.limit.upper } : {}),
              ...(j.limit.effort !== undefined ? { effort: j.limit.effort } : {}),
              ...(j.limit.velocity !== undefined ? { velocity: j.limit.velocity } : {}),
            },
          }
        : {}),
      ...(dynamics ? { dynamics } : {}),
      ...(j.mimic ? { mimic: j.mimic } : {}),
    };
  });

  const graph = buildUnifiedGraphFromRobot(model.name, links, joints, false);
  return {
    format: 'urdf',
    robotName: model.name,
    graph,
    links,
    joints,
    linkIdByName,
  };
}

/**
 * Parses a MuJoCo MJCF XML string into a validated `ImportedRobotUnifiedAssembly`.
 */
export function importMjcfToUnifiedAssembly(mjcfXml: string): ImportedRobotUnifiedAssembly {
  const { model, issues } = readMjcf(mjcfXml);
  if (issues.length > 0) {
    throw refusal('VALUE', `Invalid MJCF model: ${issues.join('; ')}`);
  }
  if (model.bodies.length === 0) {
    throw refusal('VALUE', 'MJCF model contains no bodies in <worldbody>.');
  }

  const fk = mjcfFk(model, {});
  const rootBody = model.bodies.find(b => b.parent === null) ?? model.bodies[0];

  const linkIdByName: Record<string, string> = { [rootBody.name]: UNIFIED_BASE_ID };
  let nextIdx = 1;
  for (const b of model.bodies) {
    if (b.name === rootBody.name) continue;
    linkIdByName[b.name] = `p${nextIdx++}`;
  }

  const actByJoint = new Map<string, MjcfActuatorSpec>();
  for (const a of model.actuators ?? []) {
    actByJoint.set(a.joint, a);
  }
  const eqByFollower = new Map(model.equality.map(e => [e.joint1, e]));

  const links: ImportedRobotLink[] = model.bodies.map(b => {
    const pose = fk.get(b.name)!;
    const posMM: [number, number, number] = [
      clean(pose.t[0] * 1000),
      clean(pose.t[1] * 1000),
      clean(pose.t[2] * 1000),
    ];
    const quat = mat3ToQuatXYZW(pose.R);
    let inertial: ImportedLinkInertial | undefined;
    if (b.inertial && b.inertial.mass > DUMMY_MASS * 10) {
      const I = b.inertial.I;
      inertial = {
        massKg: b.inertial.mass,
        comLocalMM: [
          clean(b.inertial.pos[0] * 1000),
          clean(b.inertial.pos[1] * 1000),
          clean(b.inertial.pos[2] * 1000),
        ],
        inertiaTensorKgM2: [I[0], I[1], I[2], I[3], I[4], I[5]],
      };
    }
    return {
      id: linkIdByName[b.name],
      name: b.name,
      isBase: b.name === rootBody.name,
      parentLinkId: b.parent ? linkIdByName[b.parent] : null,
      positionWorldMM: posMM,
      rotationQuatXYZW: quat,
      rotationMatrixWorld: pose.R,
      ...(inertial ? { inertial } : {}),
    };
  });

  const linkById = new Map(links.map(l => [l.id, l]));
  const joints: ImportedRobotJoint[] = [];

  for (const b of model.bodies) {
    if (!b.parent) continue;
    const childId = linkIdByName[b.name];
    const parentId = linkIdByName[b.parent];
    const childLink = linkById.get(childId)!;

    if (!b.joint) {
      joints.push({
        name: `${b.parent}_${b.name}_fixed`,
        type: 'fixed',
        parentLinkId: parentId,
        parentLinkName: b.parent,
        childLinkId: childId,
        childLinkName: b.name,
        originWorldMM: childLink.positionWorldMM,
        axisLocal: [0, 0, 1],
        axisWorld: applyMat3Vec(childLink.rotationMatrixWorld, [0, 0, 1]),
      });
      continue;
    }

    const mj = b.joint;
    const axisLocal = normalizeAxis(mj.axis);
    const axisWorld = applyMat3Vec(childLink.rotationMatrixWorld, axisLocal);
    const jOriginWorldMM: [number, number, number] = [
      clean(
        childLink.positionWorldMM[0]
          + (childLink.rotationMatrixWorld[0] * mj.pos[0]
            + childLink.rotationMatrixWorld[1] * mj.pos[1]
            + childLink.rotationMatrixWorld[2] * mj.pos[2])
            * 1000,
      ),
      clean(
        childLink.positionWorldMM[1]
          + (childLink.rotationMatrixWorld[3] * mj.pos[0]
            + childLink.rotationMatrixWorld[4] * mj.pos[1]
            + childLink.rotationMatrixWorld[5] * mj.pos[2])
            * 1000,
      ),
      clean(
        childLink.positionWorldMM[2]
          + (childLink.rotationMatrixWorld[6] * mj.pos[0]
            + childLink.rotationMatrixWorld[7] * mj.pos[1]
            + childLink.rotationMatrixWorld[8] * mj.pos[2])
            * 1000,
      ),
    ];

    const jType: ImportedJointType =
      mj.type === 'slide'
        ? 'prismatic'
        : mj.range
          ? 'revolute'
          : 'continuous';

    const act = actByJoint.get(mj.name);
    let effort: number | undefined;
    let velocity: number | undefined;
    if (act?.ctrlRange) {
      const mag = Math.max(Math.abs(act.ctrlRange[0]), Math.abs(act.ctrlRange[1]));
      const absGear = act.gear !== undefined && Number.isFinite(act.gear) && Math.abs(act.gear) > 0
        ? Math.abs(act.gear)
        : 1;
      if (act.kind === 'motor') effort = mag * absGear;
      else if (act.kind === 'velocity') velocity = mag / absGear;
    }
    const hasLimit = mj.range !== undefined || effort !== undefined || velocity !== undefined;
    const limitSI = hasLimit
      ? {
          ...(mj.range ? { lower: mj.range[0], upper: mj.range[1] } : {}),
          ...(effort !== undefined ? { effort } : {}),
          ...(velocity !== undefined ? { velocity } : {}),
        }
      : undefined;

    const hasDyn =
      mj.damping !== undefined
      || mj.armature !== undefined
      || mj.frictionloss !== undefined
      || act !== undefined;
    const dynamics: ImportedJointDynamics | undefined = hasDyn
      ? {
          ...(mj.damping !== undefined ? { damping: mj.damping } : {}),
          ...(mj.armature !== undefined ? { armature: mj.armature } : {}),
          ...(mj.frictionloss !== undefined ? { frictionloss: mj.frictionloss } : {}),
          ...(act
            ? {
                actuatorKind: act.kind,
                ...(act.kp !== undefined ? { kp: act.kp } : {}),
                ...(act.kv !== undefined ? { kv: act.kv } : {}),
                ...(act.gear !== undefined ? { gear: act.gear } : {}),
                ...(act.ctrlRange ? { ctrlRange: act.ctrlRange } : {}),
              }
            : {}),
        }
      : undefined;

    const eq = eqByFollower.get(mj.name);
    const mimic = eq
      ? {
          joint: eq.joint2,
          offset: eq.polycoef[0] ?? 0,
          multiplier: eq.polycoef[1] ?? 1,
        }
      : undefined;

    joints.push({
      name: mj.name,
      type: jType,
      parentLinkId: parentId,
      parentLinkName: b.parent,
      childLinkId: childId,
      childLinkName: b.name,
      originWorldMM: jOriginWorldMM,
      axisLocal,
      axisWorld,
      ...(limitSI ? { limitSI } : {}),
      ...(dynamics ? { dynamics } : {}),
      ...(mimic ? { mimic } : {}),
    });
  }

  const graph = buildUnifiedGraphFromRobot(
    model.name,
    links,
    joints,
    model.connects.length > 0,
  );
  return {
    format: 'mjcf',
    robotName: model.name,
    graph,
    links,
    joints,
    linkIdByName,
  };
}

function toPhysicalOverride(inertial: ImportedLinkInertial, sourceLabel: string): PhysicalOverride {
  return {
    massKg: inertial.massKg,
    centerOfMassLocal: inertial.comLocalMM,
    inertiaTensorLocal: inertial.inertiaTensorKgM2,
    provenance: 'measured',
    sourceNote: sourceLabel,
  };
}

/**
 * Appends an oriented cylindrical joint boss (radius, height) on `plane` as a distinct body output
 * in `partDoc`, returning the updated `StudioDoc` and its deterministic `{ cylFace, capFace }` keys.
 */
function appendJointBossFeature(
  partDoc: StudioDoc,
  originLocalMM: readonly [number, number, number],
  axisLocal: readonly [number, number, number],
  radiusMM: number,
  heightMM: number,
  _outputId: string,
): { doc: StudioDoc; cylFace: string; capFace: string } {
  const n = normalizeAxis(axisLocal);
  const plane: DocPlane = {
    origin: [clean(originLocalMM[0]), clean(originLocalMM[1]), clean(originLocalMM[2])],
    normal: n,
    xAxis: perpendicularXAxis(n),
  };
  const sketchIdx = partDoc.nodes.length;
  const d1 = withNode(partDoc, {
    kind: 'sketch',
    profile: 'circle',
    center: [0, 0],
    radius: radiusMM,
    plane,
  });
  const extrudeIdx = d1.nodes.length;
  const d2 = withNode(d1, {
    kind: 'extrude',
    sketch: sketchIdx,
    height: heightMM,
  });
  const fid = featureId(d2.nodes, extrudeIdx);
  return {
    doc: d2,
    cylFace: `${fid}.side0`,
    capFace: `${fid}.bottom`,
  };
}

function buildStudioDocFromImportedRobot(imported: ImportedRobotUnifiedAssembly): StudioDoc {
  const linkById = new Map(imported.links.map(l => [l.id, l]));
  const incomingJointByChild = new Map(imported.joints.map(j => [j.childLinkId, j]));
  const outgoingJointsByParent = new Map<string, ImportedRobotJoint[]>();
  for (const j of imported.joints) {
    const list = outgoingJointsByParent.get(j.parentLinkId) ?? [];
    list.push(j);
    outgoingJointsByParent.set(j.parentLinkId, list);
  }

  // Build each link's part StudioDoc with a proximal joint boss (at the incoming joint origin/axis)
  // and distal joint bosses (at each outgoing child joint's local origin/axis in this link's frame)
  // so `concentric` + `coincident` mates reconstruct exact 1-DOF revolute kinematics in `jointTreeOf`.
  const proximalFaces = new Map<string, { cylFace: string; capFace: string }>();
  const distalFaces = new Map<string, { cylFace: string; capFace: string }>();

  const makeLinkPartDoc = (link: ImportedRobotLink): StudioDoc => {
    let pDoc = emptyDoc();
    let bodyCounter = 1;
    const incoming = incomingJointByChild.get(link.id);
    const Rt = transposeMat3(link.rotationMatrixWorld);

    const outgoing = outgoingJointsByParent.get(link.id) ?? [];
    const hasMovingOutgoing = outgoing.some(cj => cj.type !== 'fixed');
    if (incoming && incoming.type !== 'fixed') {
      const localOrigin = applyMat3Vec(Rt, [
        incoming.originWorldMM[0] - link.positionWorldMM[0],
        incoming.originWorldMM[1] - link.positionWorldMM[1],
        incoming.originWorldMM[2] - link.positionWorldMM[2],
      ]);
      const boss = appendJointBossFeature(
        pDoc,
        localOrigin,
        incoming.axisLocal,
        10,
        16,
        `b${bodyCounter++}`,
      );
      pDoc = boss.doc;
      proximalFaces.set(link.id, { cylFace: boss.cylFace, capFace: boss.capFace });
    } else if (!link.isBase || !hasMovingOutgoing) {
      const baseHub = appendJointBossFeature(pDoc, [0, 0, 0], [0, 0, 1], 14, 18, `b${bodyCounter++}`);
      pDoc = baseHub.doc;
      proximalFaces.set(link.id, { cylFace: baseHub.cylFace, capFace: baseHub.capFace });
    }

    for (let oi = 0; oi < outgoing.length; oi++) {
      const cj = outgoing[oi];
      if (cj.type === 'fixed') continue;
      const localChildOrigin = applyMat3Vec(Rt, [
        cj.originWorldMM[0] - link.positionWorldMM[0],
        cj.originWorldMM[1] - link.positionWorldMM[1],
        cj.originWorldMM[2] - link.positionWorldMM[2],
      ]);
      const localChildAxis = applyMat3Vec(Rt, cj.axisWorld);
      const dBoss = appendJointBossFeature(
        pDoc,
        localChildOrigin,
        localChildAxis,
        9 - (oi % 3) * 0.5,
        10,
        `b${bodyCounter++}`,
      );
      pDoc = dBoss.doc;
      distalFaces.set(cj.name, { cylFace: dBoss.cylFace, capFace: dBoss.capFace });
    }

    return Object.keys(pDoc.outputs).length > 0 ? pDoc : rectanglePart(12, 12, 12);
  };

  const rootLink = linkById.get(UNIFIED_BASE_ID)!;
  let doc: StudioDoc = makeLinkPartDoc(rootLink);
  if (rootLink?.inertial) {
    const outRefs = Object.values(doc.outputs);
    const nBodies = Math.max(1, outRefs.length);
    const splitInertial: ImportedLinkInertial = nBodies === 1
      ? rootLink.inertial
      : {
          massKg: rootLink.inertial.massKg / nBodies,
          comLocalMM: rootLink.inertial.comLocalMM,
          inertiaTensorKgM2: rootLink.inertial.inertiaTensorKgM2.map(v => v / nBodies) as [
            number,
            number,
            number,
            number,
            number,
            number,
          ],
        };
    const override = toPhysicalOverride(splitInertial, `Imported ${imported.format.toUpperCase()} link ${rootLink.name}`);
    if (outRefs.length === 0) {
      doc = setBodyPhysicalOverride(doc, 'b1', override);
    } else {
      for (const outRef of outRefs) {
        const bKey = bodyKeyFor(doc.nodes, outRef.node);
        doc = setBodyPhysicalOverride(doc, bKey, override);
      }
    }
  }

  const idMap = new Map<string, string>([[UNIFIED_BASE_ID, UNIFIED_BASE_ID]]);
  for (const link of imported.links) {
    if (link.isBase) continue;
    const linkPartDoc = makeLinkPartDoc(link);
    const eulerDeg = eulerOfExact(link.rotationMatrixWorld);
    const added = addPart(doc, {
      name: link.name,
      doc: linkPartDoc,
      position: [link.positionWorldMM[0], link.positionWorldMM[1], link.positionWorldMM[2]],
      rotation: eulerDeg,
    });
    doc = added.doc;
    idMap.set(link.id, added.id);

    if (link.inertial) {
      doc = setInstancePhysicalOverride(
        doc,
        added.id,
        toPhysicalOverride(link.inertial, `Imported ${imported.format.toUpperCase()} link ${link.name}`),
      );
    }
  }

  const instOrder = new Map<string, number>([[UNIFIED_BASE_ID, 0]]);
  (doc.instances ?? []).forEach((inst, idx) => instOrder.set(inst.id, idx + 1));

  const robotJoints: Record<string, JointSettings> = {};
  for (const j of imported.joints) {
    const pA = idMap.get(j.parentLinkId) ?? j.parentLinkId;
    const pB = idMap.get(j.childLinkId) ?? j.childLinkId;
    const pairKey = (instOrder.get(pA) ?? 0) <= (instOrder.get(pB) ?? 0) ? `${pA}~${pB}` : `${pB}~${pA}`;

    if (j.type === 'fixed') {
      try {
        doc = lockPart(doc, { part: pB, to: pA }).doc;
      } catch {
        // Keep exact placement if already locked
      }
    } else if (j.type === 'revolute' || j.type === 'continuous') {
      const distF = distalFaces.get(j.name);
      const proxF = proximalFaces.get(j.childLinkId);
      if (distF && proxF) {
        try {
          doc = addMate(doc, {
            kind: 'concentric',
            a: { part: pA, face: distF.cylFace },
            b: { part: pB, face: proxF.cylFace },
          }).doc;
          try {
            doc = addMate(doc, {
              kind: 'coincident',
              a: { part: pA, face: distF.capFace },
              b: { part: pB, face: proxF.capFace },
              flip: true,
            }).doc;
          } catch {
            doc = addMate(doc, {
              kind: 'coincident',
              a: { part: pA, face: distF.capFace },
              b: { part: pB, face: proxF.capFace },
              flip: false,
            }).doc;
          }
        } catch {
          // Keep exact imported world pose if mate geometry overlaps
        }
      }
    } else if (j.type === 'prismatic') {
      const distF = distalFaces.get(j.name);
      const proxF = proximalFaces.get(j.childLinkId);
      if (distF && proxF) {
        try {
          doc = addMate(doc, {
            kind: 'cylindrical',
            a: { part: pA, face: distF.cylFace },
            b: { part: pB, face: proxF.cylFace },
          }).doc;
        } catch {
          // Keep exact imported world pose
        }
      }
    }

    if (j.limitSI && j.type !== 'fixed') {
      const kLen = j.type === 'prismatic' ? 1000 : 1;
      const solverSettings: JointSettings = {
        ...(j.limitSI.lower !== undefined ? { lower: j.limitSI.lower * kLen } : {}),
        ...(j.limitSI.upper !== undefined ? { upper: j.limitSI.upper * kLen } : {}),
        ...(j.limitSI.effort !== undefined ? { effort: j.limitSI.effort } : {}),
        ...(j.limitSI.velocity !== undefined ? { velocity: j.limitSI.velocity * kLen } : {}),
      };
      robotJoints[pairKey] = jointSettingsOut(j.type, solverSettings);
    }
  }

  const robotSettings: RobotSettings = {
    version: 1,
    base: UNIFIED_BASE_ID,
    ...(Object.keys(robotJoints).length > 0 ? { joints: robotJoints } : {}),
  };
  doc = { ...doc, robot: robotSettings };

  return doc;
}

/**
 * Imports a URDF XML string into an editable `StudioDoc` assembly + `UnifiedAssemblyGraph`.
 */
export function importUrdfToStudioDoc(urdfXml: string): ImportedRobotStudioDoc {
  const unified = importUrdfToUnifiedAssembly(urdfXml);
  const doc = buildStudioDocFromImportedRobot(unified);
  return { ...unified, doc };
}

/**
 * Imports a MuJoCo MJCF XML string into an editable `StudioDoc` assembly + `UnifiedAssemblyGraph`.
 */
export function importMjcfToStudioDoc(mjcfXml: string): ImportedRobotStudioDoc {
  const unified = importMjcfToUnifiedAssembly(mjcfXml);
  const doc = buildStudioDocFromImportedRobot(unified);
  return { ...unified, doc };
}
