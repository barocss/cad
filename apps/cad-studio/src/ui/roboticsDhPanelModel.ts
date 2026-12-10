import {
  analyzeRobotManipulator,
  type DhJointParam,
  type RobotManipulatorResult,
} from '@barocss/cad-cae/mechanical';

export type RobotDhPresetId = 'ur5e-6dof' | 'scara-4dof' | 'planar-3dof';

export interface RobotDhPreset {
  readonly id: RobotDhPresetId;
  readonly label: string;
  readonly subtitle: string;
  readonly joints: readonly DhJointParam[];
  readonly defaultPayloadN: number;
  readonly defaultLateralN: number;
}

export const ROBOT_DH_PRESETS: readonly RobotDhPreset[] = [
  {
    id: 'ur5e-6dof',
    label: 'UR5e-Class 6-DOF Articulated',
    subtitle: '6R industrial cobot · 850 mm nominal reach',
    defaultPayloadN: 50,
    defaultLateralN: 10,
    joints: [
      { type: 'revolute', aM: 0, alphaDeg: 90, dM: 0.163, thetaOffsetDeg: 0, jointValue: 15, torqueLimit: 150 },
      { type: 'revolute', aM: 0.425, alphaDeg: 0, dM: 0, thetaOffsetDeg: 0, jointValue: 35, torqueLimit: 150 },
      { type: 'revolute', aM: 0.392, alphaDeg: 0, dM: 0, thetaOffsetDeg: 0, jointValue: -55, torqueLimit: 150 },
      { type: 'revolute', aM: 0, alphaDeg: 90, dM: 0.133, thetaOffsetDeg: 0, jointValue: 20, torqueLimit: 28 },
      { type: 'revolute', aM: 0, alphaDeg: -90, dM: 0.1, thetaOffsetDeg: 0, jointValue: -45, torqueLimit: 28 },
      { type: 'revolute', aM: 0, alphaDeg: 0, dM: 0.1, thetaOffsetDeg: 0, jointValue: 0, torqueLimit: 28 },
    ],
  },
  {
    id: 'scara-4dof',
    label: 'SCARA 4-DOF RRPR Assembly',
    subtitle: 'High-speed pick-and-place · 600 mm reach',
    defaultPayloadN: 30,
    defaultLateralN: 15,
    joints: [
      { type: 'revolute', aM: 0.35, alphaDeg: 0, dM: 0.25, thetaOffsetDeg: 0, jointValue: 25, torqueLimit: 60 },
      { type: 'revolute', aM: 0.25, alphaDeg: 180, dM: 0, thetaOffsetDeg: 0, jointValue: -40, torqueLimit: 35 },
      { type: 'prismatic', aM: 0, alphaDeg: 0, dM: 0.05, thetaOffsetDeg: 0, jointValue: 0.08, torqueLimit: 120 },
      { type: 'revolute', aM: 0, alphaDeg: 0, dM: 0.05, thetaOffsetDeg: 0, jointValue: 15, torqueLimit: 12 },
    ],
  },
  {
    id: 'planar-3dof',
    label: '3-DOF RRR Articulated Arm',
    subtitle: 'Compact 3R benchtop manipulator · 700 mm reach',
    defaultPayloadN: 25,
    defaultLateralN: 5,
    joints: [
      { type: 'revolute', aM: 0, alphaDeg: 90, dM: 0.15, thetaOffsetDeg: 0, jointValue: 10, torqueLimit: 80 },
      { type: 'revolute', aM: 0.35, alphaDeg: 0, dM: 0, thetaOffsetDeg: 0, jointValue: 40, torqueLimit: 80 },
      { type: 'revolute', aM: 0.3, alphaDeg: 0, dM: 0, thetaOffsetDeg: 0, jointValue: -65, torqueLimit: 45 },
    ],
  },
] as const;

export interface RobotDhEvalInput {
  readonly presetId: RobotDhPresetId;
  readonly jointValues: readonly number[];
  readonly payloadForceZN: number;
  readonly lateralForceXN: number;
}

export interface RobotDhEvalSummary {
  readonly preset: RobotDhPreset;
  readonly result: RobotManipulatorResult;
  readonly jointEntries: readonly {
    readonly index: number;
    readonly type: DhJointParam['type'];
    readonly value: number;
    readonly torque: number;
    readonly limit: number;
    readonly utilizationPct: number;
  }[];
  readonly maxUtilizationPct: number;
}

export function getRobotDhPreset(id: RobotDhPresetId): RobotDhPreset {
  return ROBOT_DH_PRESETS.find(p => p.id === id) ?? ROBOT_DH_PRESETS[0];
}

export function evaluateRobotDhKinematics(input: RobotDhEvalInput): RobotDhEvalSummary {
  const preset = getRobotDhPreset(input.presetId);
  const joints: DhJointParam[] = preset.joints.map((j, i) => ({
    ...j,
    jointValue: input.jointValues[i] ?? j.jointValue,
  }));
  const result = analyzeRobotManipulator({
    joints,
    endEffectorWrench: [input.lateralForceXN, 0, -Math.max(0, input.payloadForceZN), 0, 0, 0],
  });
  let maxUtilizationPct = 0;
  const jointEntries = joints.map((j, i) => {
    const torque = result.staticJointTorques[i] ?? 0;
    const limit = j.torqueLimit ?? 100;
    const utilizationPct = limit > 0 ? (Math.abs(torque) / limit) * 100 : 0;
    if (utilizationPct > maxUtilizationPct) maxUtilizationPct = utilizationPct;
    return { index: i + 1, type: j.type, value: j.jointValue, torque, limit, utilizationPct };
  });
  return { preset, result, jointEntries, maxUtilizationPct };
}
