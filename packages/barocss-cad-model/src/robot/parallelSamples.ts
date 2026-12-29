// Declarative sample specifications & StudioDoc builders for spatial parallel mechanisms (#4912):
// 6-DOF Stewart/Gough platform, 3-DOF Delta robot, and 2-DOF 5-bar parallel mechanism.
import type { ParallelMechanismSpec } from '../doc/domainTypes';
import type { ModelNode } from '../doc/nodeTypes';
import type { Vec3 } from '../doc/refTypes';
import { emptyDoc, type PartInstance, type StudioDoc } from '../doc/types';

const DEG = Math.PI / 180;

function diskDoc(radius: number, height: number, zOffset = 0): StudioDoc {
  const nodes: ModelNode[] = [
    {
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius,
      ...(zOffset !== 0 ? { plane: { origin: [0, 0, zOffset], normal: [0, 0, 1], xAxis: [1, 0, 0] } } : {}),
    } as ModelNode,
    { kind: 'extrude', sketch: 0, height } as ModelNode,
  ];
  return { ...emptyDoc(), nodes };
}

function plateDoc(width: number, depth: number, height: number): StudioDoc {
  const nodes: ModelNode[] = [
    { kind: 'sketch', profile: 'rectangle', min: [-width / 2, -depth / 2], max: [width / 2, depth / 2] } as ModelNode,
    { kind: 'extrude', sketch: 0, height } as ModelNode,
  ];
  return { ...emptyDoc(), nodes };
}

function circlePoint(radius: number, angleDeg: number, z: number): Vec3 {
  const rad = angleDeg * DEG;
  return [+(radius * Math.cos(rad)).toFixed(6), +(radius * Math.sin(rad)).toFixed(6), z];
}

/** 6-DOF semi-regular Stewart/Gough hexapod platform specification (6-UPS). */
export function createStewartPlatformSpec(): ParallelMechanismSpec {
  const baseRadius = 120;
  const platRadius = 75;
  const baseZ = 12;
  const platLocalZ = -6;
  // Classic 6-3 paired hexapod anchor layout: every leg spans ±34° azimuth cleanly without crossing.
  const pairs: readonly [string, number, number][] = [
    ['leg1', 12, 46],
    ['leg2', 108, 74],
    ['leg3', 132, 166],
    ['leg4', 228, 194],
    ['leg5', 252, 286],
    ['leg6', 348, 314],
  ];
  return {
    id: 'stewart-6dof',
    name: '6-DOF Stewart platform',
    kind: 'stewart-6dof',
    branch: 'platform-above',
    baseNormal: [0, 0, 1],
    nominalPose: { position: [0, 0, 170], rotation: [0, 0, 0] },
    platformRadiusMm: 85,
    platformThicknessMm: 12,
    baseRadiusMm: 135,
    baseThicknessMm: 12,
    minClearanceMm: 0,
    platformInstanceId: 'platform',
    legs: pairs.map(([id, baseDeg, platDeg]) => ({
      id,
      baseAnchor: circlePoint(baseRadius, baseDeg, baseZ),
      platformAnchor: circlePoint(platRadius, platDeg, platLocalZ),
      actuatorKind: 'prismatic',
      baseJoint: 'universal',
      platformJoint: 'spherical',
      limit: { min: 115, max: 245 },
      baseJointMaxTiltRad: 65 * DEG,
      platformJointMaxTiltRad: 65 * DEG,
      radiusMm: 6,
    })),
  };
}

/** Ready-to-open StudioDoc for the 6-DOF Stewart platform sample. */
export function createStewartPlatformSampleDoc(): StudioDoc {
  const parallel = createStewartPlatformSpec();
  const base = diskDoc(135, 12, 0);
  const platformDoc = diskDoc(85, 12, -6);
  const platform: PartInstance = {
    id: 'platform',
    name: 'moving platform',
    doc: platformDoc,
    position: [...parallel.nominalPose.position],
    rotation: [0, 0, 0],
  };
  return {
    ...base,
    instances: [platform],
    mates: [],
    robot: { version: 1, parallel },
  };
}

/** 3-DOF translational Delta robot specification (3-RUU, hanging platform-below / elbow-out). */
export function createDeltaRobotSpec(): ParallelMechanismSpec {
  const baseRadius = 110;
  const platRadius = 45;
  const azimuths = [0, 120, 240] as const;
  return {
    id: 'delta-3dof',
    name: '3-DOF Delta robot',
    kind: 'delta-3dof',
    branch: 'platform-below',
    elbowBranch: 'elbow-out',
    baseNormal: [0, 0, 1],
    nominalPose: { position: [0, 0, -240], rotation: [0, 0, 0] },
    platformRadiusMm: 52,
    platformThicknessMm: 10,
    baseRadiusMm: 125,
    baseThicknessMm: 12,
    minClearanceMm: 0,
    platformInstanceId: 'platform',
    legs: azimuths.map((deg, idx) => {
      const rad = deg * DEG;
      const radialDir: Vec3 = [+Math.cos(rad).toFixed(6), +Math.sin(rad).toFixed(6), 0];
      return {
        id: `arm${idx + 1}`,
        baseAnchor: circlePoint(baseRadius, deg, 0),
        platformAnchor: circlePoint(platRadius, deg, 0),
        actuatorKind: 'revolute',
        baseJoint: 'revolute',
        platformJoint: 'universal',
        limit: { min: -0.65, max: 1.35 },
        upperArmLengthMm: 130,
        forearmLengthMm: 300,
        radialDir,
        radiusMm: 7,
        forearmRadiusMm: 5,
      };
    }),
  };
}

/** Ready-to-open StudioDoc for the 3-DOF Delta robot sample. */
export function createDeltaRobotSampleDoc(): StudioDoc {
  const parallel = createDeltaRobotSpec();
  const base = diskDoc(125, 12, 0);
  const platformDoc = diskDoc(52, 10, -5);
  const platform: PartInstance = {
    id: 'platform',
    name: 'end-effector platform',
    doc: platformDoc,
    position: [...parallel.nominalPose.position],
    rotation: [0, 0, 0],
  };
  return {
    ...base,
    instances: [platform],
    mates: [],
    robot: { version: 1, parallel },
  };
}

/** 2-DOF planar 5-bar parallel mechanism specification (2-RRR, elbow-out). */
export function createFiveBarParallelSpec(): ParallelMechanismSpec {
  return {
    id: 'five-bar-2dof',
    name: '2-DOF 5-bar parallel linkage',
    kind: 'five-bar-2dof',
    branch: 'elbow-out',
    elbowBranch: 'elbow-out',
    baseNormal: [0, 0, 1],
    nominalPose: { position: [0, 140, 0], rotation: [0, 0, 0] },
    platformRadiusMm: 14,
    platformThicknessMm: 8,
    minClearanceMm: 0,
    platformInstanceId: 'platform',
    legs: [
      {
        id: 'left',
        baseAnchor: [-60, 0, 0],
        platformAnchor: [0, 0, 0],
        actuatorKind: 'revolute',
        baseJoint: 'revolute',
        platformJoint: 'revolute',
        limit: { min: -Math.PI, max: Math.PI },
        upperArmLengthMm: 90,
        forearmLengthMm: 110,
        radiusMm: 5,
        forearmRadiusMm: 4,
      },
      {
        id: 'right',
        baseAnchor: [60, 0, 0],
        platformAnchor: [0, 0, 0],
        actuatorKind: 'revolute',
        baseJoint: 'revolute',
        platformJoint: 'revolute',
        limit: { min: -Math.PI, max: Math.PI },
        upperArmLengthMm: 90,
        forearmLengthMm: 110,
        radiusMm: 5,
        forearmRadiusMm: 4,
      },
    ],
  };
}

/** Ready-to-open StudioDoc for the 2-DOF 5-bar parallel linkage sample. */
export function createFiveBarParallelSampleDoc(): StudioDoc {
  const parallel = createFiveBarParallelSpec();
  const base = plateDoc(150, 24, 10);
  const platformDoc = diskDoc(14, 8, 0);
  const platform: PartInstance = {
    id: 'platform',
    name: 'end-effector',
    doc: platformDoc,
    position: [...parallel.nominalPose.position],
    rotation: [0, 0, 0],
  };
  return {
    ...base,
    instances: [platform],
    mates: [],
    robot: { version: 1, parallel },
  };
}

export const PARALLEL_ROBOT_SAMPLE_IDS = ['stewart-6dof', 'delta-3dof'] as const;
export type ParallelRobotSampleId = (typeof PARALLEL_ROBOT_SAMPLE_IDS)[number];
