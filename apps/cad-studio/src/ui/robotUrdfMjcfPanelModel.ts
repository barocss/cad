import {
  analyzeRobotSelfCollisionAndTorque,
  exportMjcfXml,
  exportUrdfXml,
  renderWorkspaceManipulabilitySvg,
  sampleWorkspaceManipulability,
  solveForwardKinematics,
  type RobotDynamicsAudit,
  type UrdfRobotModel,
  type WorkspaceManipulabilityReport,
} from '@barocss/cad-cae/robotics';

export type RobotExportPresetId =
  | 'ur5e-6dof-cobot'
  | 'compact-desktop-6dof'
  | 'heavy-palletizer-6dof';

export interface RobotExportPresetMeta {
  readonly id: RobotExportPresetId;
  readonly label: string;
  readonly endEffectorLink: string;
  readonly defaultPayloadKg: number;
  readonly robot: UrdfRobotModel;
}

const UR5E_MODEL: UrdfRobotModel = {
  name: 'barocss_ur5e_6dof',
  links: [
    { name: 'base_link', inertial: { massKg: 4.0, ixx: 0.01, iyy: 0.01, izz: 0.015 } },
    { name: 'shoulder_link', inertial: { massKg: 3.7, ixx: 0.012, iyy: 0.012, izz: 0.008 }, visual: { geometry: { kind: 'cylinder', radius: 0.06, length: 0.16 } } },
    { name: 'upper_arm_link', inertial: { massKg: 8.4, origin: { xyz: [0.21, 0, 0] }, ixx: 0.015, iyy: 0.13, izz: 0.13 }, visual: { origin: { xyz: [0.21, 0, 0] }, geometry: { kind: 'box', size: [0.425, 0.08, 0.08] } } },
    { name: 'forearm_link', inertial: { massKg: 2.3, origin: { xyz: [0.19, 0, 0] }, ixx: 0.006, iyy: 0.04, izz: 0.04 }, visual: { origin: { xyz: [0.19, 0, 0] }, geometry: { kind: 'box', size: [0.392, 0.065, 0.065] } } },
    { name: 'wrist_1_link', inertial: { massKg: 1.2, ixx: 0.002, iyy: 0.002, izz: 0.002 }, visual: { geometry: { kind: 'cylinder', radius: 0.045, length: 0.11 } } },
    { name: 'wrist_2_link', inertial: { massKg: 1.2, ixx: 0.002, iyy: 0.002, izz: 0.002 }, visual: { geometry: { kind: 'cylinder', radius: 0.045, length: 0.1 } } },
    { name: 'tool0', inertial: { massKg: 0.5, ixx: 0.001, iyy: 0.001, izz: 0.001 }, visual: { geometry: { kind: 'sphere', radius: 0.035 } } },
  ],
  joints: [
    { name: 'j1_base', type: 'revolute', parent: 'base_link', child: 'shoulder_link', origin: { xyz: [0, 0, 0.163] }, axis: [0, 0, 1], limit: { lower: -3.14, upper: 3.14, effort: 150, velocity: 3.14 } },
    { name: 'j2_shoulder', type: 'revolute', parent: 'shoulder_link', child: 'upper_arm_link', origin: { xyz: [0, 0, 0] }, axis: [0, 1, 0], limit: { lower: -2.4, upper: 0.4, effort: 150, velocity: 3.14 } },
    { name: 'j3_elbow', type: 'revolute', parent: 'upper_arm_link', child: 'forearm_link', origin: { xyz: [0.425, 0, 0] }, axis: [0, 1, 0], limit: { lower: -2.6, upper: 2.6, effort: 150, velocity: 3.14 } },
    { name: 'j4_wrist1', type: 'revolute', parent: 'forearm_link', child: 'wrist_1_link', origin: { xyz: [0.392, 0, 0] }, axis: [0, 1, 0], limit: { lower: -3.14, upper: 3.14, effort: 28, velocity: 6.28 } },
    { name: 'j5_wrist2', type: 'revolute', parent: 'wrist_1_link', child: 'wrist_2_link', origin: { xyz: [0, 0.1, 0] }, axis: [0, 0, 1], limit: { lower: -3.14, upper: 3.14, effort: 28, velocity: 6.28 } },
    { name: 'j6_wrist3', type: 'revolute', parent: 'wrist_2_link', child: 'tool0', origin: { xyz: [0.095, 0, 0] }, axis: [1, 0, 0], limit: { lower: -3.14, upper: 3.14, effort: 28, velocity: 6.28 } },
  ],
};

const COMPACT_MODEL: UrdfRobotModel = {
  name: 'barocss_desktop_6dof',
  links: [
    { name: 'base_link', inertial: { massKg: 1.5, ixx: 0.004, iyy: 0.004, izz: 0.006 } },
    { name: 'shoulder_link', inertial: { massKg: 0.9, ixx: 0.002, iyy: 0.002, izz: 0.002 }, visual: { geometry: { kind: 'cylinder', radius: 0.035, length: 0.09 } } },
    { name: 'upper_arm_link', inertial: { massKg: 1.6, origin: { xyz: [0.12, 0, 0] }, ixx: 0.003, iyy: 0.015, izz: 0.015 }, visual: { origin: { xyz: [0.12, 0, 0] }, geometry: { kind: 'box', size: [0.24, 0.045, 0.045] } } },
    { name: 'forearm_link', inertial: { massKg: 0.8, origin: { xyz: [0.1, 0, 0] }, ixx: 0.001, iyy: 0.008, izz: 0.008 }, visual: { origin: { xyz: [0.1, 0, 0] }, geometry: { kind: 'box', size: [0.21, 0.038, 0.038] } } },
    { name: 'wrist_1_link', inertial: { massKg: 0.35, ixx: 0.0005, iyy: 0.0005, izz: 0.0005 }, visual: { geometry: { kind: 'cylinder', radius: 0.025, length: 0.06 } } },
    { name: 'wrist_2_link', inertial: { massKg: 0.35, ixx: 0.0005, iyy: 0.0005, izz: 0.0005 }, visual: { geometry: { kind: 'cylinder', radius: 0.025, length: 0.06 } } },
    { name: 'tool0', inertial: { massKg: 0.2, ixx: 0.0002, iyy: 0.0002, izz: 0.0002 }, visual: { geometry: { kind: 'sphere', radius: 0.022 } } },
  ],
  joints: [
    { name: 'j1_base', type: 'revolute', parent: 'base_link', child: 'shoulder_link', origin: { xyz: [0, 0, 0.1] }, axis: [0, 0, 1], limit: { lower: -3.14, upper: 3.14, effort: 35, velocity: 4.0 } },
    { name: 'j2_shoulder', type: 'revolute', parent: 'shoulder_link', child: 'upper_arm_link', origin: { xyz: [0, 0, 0] }, axis: [0, 1, 0], limit: { lower: -2.2, upper: 0.4, effort: 35, velocity: 4.0 } },
    { name: 'j3_elbow', type: 'revolute', parent: 'upper_arm_link', child: 'forearm_link', origin: { xyz: [0.24, 0, 0] }, axis: [0, 1, 0], limit: { lower: -2.5, upper: 2.5, effort: 28, velocity: 4.5 } },
    { name: 'j4_wrist1', type: 'revolute', parent: 'forearm_link', child: 'wrist_1_link', origin: { xyz: [0.21, 0, 0] }, axis: [0, 1, 0], limit: { lower: -3.14, upper: 3.14, effort: 12, velocity: 6.0 } },
    { name: 'j5_wrist2', type: 'revolute', parent: 'wrist_1_link', child: 'wrist_2_link', origin: { xyz: [0, 0.06, 0] }, axis: [0, 0, 1], limit: { lower: -3.14, upper: 3.14, effort: 12, velocity: 6.0 } },
    { name: 'j6_wrist3', type: 'revolute', parent: 'wrist_2_link', child: 'tool0', origin: { xyz: [0.06, 0, 0] }, axis: [1, 0, 0], limit: { lower: -3.14, upper: 3.14, effort: 10, velocity: 6.0 } },
  ],
};

const PALLETIZER_MODEL: UrdfRobotModel = {
  name: 'barocss_palletizer_6dof',
  links: [
    { name: 'base_link', inertial: { massKg: 14.0, ixx: 0.05, iyy: 0.05, izz: 0.08 } },
    { name: 'shoulder_link', inertial: { massKg: 11.0, ixx: 0.04, iyy: 0.04, izz: 0.03 }, visual: { geometry: { kind: 'cylinder', radius: 0.09, length: 0.24 } } },
    { name: 'upper_arm_link', inertial: { massKg: 19.5, origin: { xyz: [0.34, 0, 0] }, ixx: 0.04, iyy: 0.45, izz: 0.45 }, visual: { origin: { xyz: [0.34, 0, 0] }, geometry: { kind: 'box', size: [0.68, 0.12, 0.12] } } },
    { name: 'forearm_link', inertial: { massKg: 9.2, origin: { xyz: [0.29, 0, 0] }, ixx: 0.02, iyy: 0.18, izz: 0.18 }, visual: { origin: { xyz: [0.29, 0, 0] }, geometry: { kind: 'box', size: [0.58, 0.095, 0.095] } } },
    { name: 'wrist_1_link', inertial: { massKg: 3.2, ixx: 0.006, iyy: 0.006, izz: 0.006 }, visual: { geometry: { kind: 'cylinder', radius: 0.065, length: 0.14 } } },
    { name: 'wrist_2_link', inertial: { massKg: 3.0, ixx: 0.005, iyy: 0.005, izz: 0.005 }, visual: { geometry: { kind: 'cylinder', radius: 0.06, length: 0.13 } } },
    { name: 'tool0', inertial: { massKg: 1.8, ixx: 0.003, iyy: 0.003, izz: 0.003 }, visual: { geometry: { kind: 'sphere', radius: 0.05 } } },
  ],
  joints: [
    { name: 'j1_base', type: 'revolute', parent: 'base_link', child: 'shoulder_link', origin: { xyz: [0, 0, 0.26] }, axis: [0, 0, 1], limit: { lower: -3.14, upper: 3.14, effort: 420, velocity: 2.2 } },
    { name: 'j2_shoulder', type: 'revolute', parent: 'shoulder_link', child: 'upper_arm_link', origin: { xyz: [0, 0, 0] }, axis: [0, 1, 0], limit: { lower: -2.2, upper: 0.3, effort: 420, velocity: 2.2 } },
    { name: 'j3_elbow', type: 'revolute', parent: 'upper_arm_link', child: 'forearm_link', origin: { xyz: [0.68, 0, 0] }, axis: [0, 1, 0], limit: { lower: -2.4, upper: 2.4, effort: 320, velocity: 2.5 } },
    { name: 'j4_wrist1', type: 'revolute', parent: 'forearm_link', child: 'wrist_1_link', origin: { xyz: [0.58, 0, 0] }, axis: [0, 1, 0], limit: { lower: -3.14, upper: 3.14, effort: 90, velocity: 4.0 } },
    { name: 'j5_wrist2', type: 'revolute', parent: 'wrist_1_link', child: 'wrist_2_link', origin: { xyz: [0, 0.13, 0] }, axis: [0, 0, 1], limit: { lower: -3.14, upper: 3.14, effort: 90, velocity: 4.0 } },
    { name: 'j6_wrist3', type: 'revolute', parent: 'wrist_2_link', child: 'tool0', origin: { xyz: [0.12, 0, 0] }, axis: [1, 0, 0], limit: { lower: -3.14, upper: 3.14, effort: 70, velocity: 4.5 } },
  ],
};

export const ROBOT_EXPORT_PRESETS: readonly RobotExportPresetMeta[] = [
  {
    id: 'ur5e-6dof-cobot',
    label: '6-DOF Cobot Arm (850 mm Reach)',
    endEffectorLink: 'tool0',
    defaultPayloadKg: 5.0,
    robot: UR5E_MODEL,
  },
  {
    id: 'compact-desktop-6dof',
    label: 'Desktop 6-DOF Arm (510 mm Reach)',
    endEffectorLink: 'tool0',
    defaultPayloadKg: 1.2,
    robot: COMPACT_MODEL,
  },
  {
    id: 'heavy-palletizer-6dof',
    label: 'Heavy 6-DOF Arm (1380 mm Reach)',
    endEffectorLink: 'tool0',
    defaultPayloadKg: 16.0,
    robot: PALLETIZER_MODEL,
  },
];

export interface RobotUrdfMjcfInput {
  readonly presetId: RobotExportPresetId;
  readonly shoulderDeg: number;
  readonly elbowDeg: number;
  readonly payloadKg: number;
  readonly includeActuators: boolean;
}

export const ROBOT_URDF_MJCF_DEFAULTS: RobotUrdfMjcfInput = {
  presetId: 'ur5e-6dof-cobot',
  shoulderDeg: -55,
  elbowDeg: 85,
  payloadKg: 5.0,
  includeActuators: true,
};

export interface RobotUrdfMjcfEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly robotName: string;
  readonly tcpPosMM: readonly [number, number, number];
  readonly workspace: WorkspaceManipulabilityReport | null;
  readonly dynamics: RobotDynamicsAudit | null;
  readonly peakTorqueNm: number;
  readonly peakTorqueJoint: string;
  readonly workspaceSvg: string;
  readonly urdfXml: string;
  readonly mjcfXml: string;
}

export function getRobotExportPreset(id: RobotExportPresetId): RobotExportPresetMeta {
  return (
    ROBOT_EXPORT_PRESETS.find((p) => p.id === id) ?? ROBOT_EXPORT_PRESETS[0]
  );
}

export function evaluateRobotUrdfMjcf(
  input: RobotUrdfMjcfInput,
): RobotUrdfMjcfEvalResult {
  const preset = getRobotExportPreset(input.presetId);
  const q: Record<string, number> = {
    j1_base: 0,
    j2_shoulder: (input.shoulderDeg * Math.PI) / 180,
    j3_elbow: (input.elbowDeg * Math.PI) / 180,
    j4_wrist1: -0.5,
    j5_wrist2: 0.4,
    j6_wrist3: 0,
  };

  try {
    const fk = solveForwardKinematics(preset.robot, q);
    const tcp = fk.linkPoses[preset.endEffectorLink]?.position ?? [0, 0, 0];
    const workspace = sampleWorkspaceManipulability(
      preset.robot,
      preset.endEffectorLink,
      140,
    );
    const dynamics = analyzeRobotSelfCollisionAndTorque(preset.robot, q, {
      payloadKg: Math.max(0, input.payloadKg),
    });
    const peak = dynamics.jointTorques.reduce(
      (best, cur) =>
        Math.abs(cur.gravityTorqueNm) > Math.abs(best.gravityTorqueNm)
          ? cur
          : best,
      dynamics.jointTorques[0],
    );

    const workspaceSvg = renderWorkspaceManipulabilitySvg(
      preset.robot,
      preset.endEffectorLink,
      q,
      workspace,
      tcp,
    );
    const urdfXml = exportUrdfXml(preset.robot);
    const mjcfXml = exportMjcfXml(preset.robot, {
      includeActuators: input.includeActuators,
    });

    return {
      valid: true,
      error: null,
      robotName: preset.robot.name,
      tcpPosMM: [tcp[0] * 1000, tcp[1] * 1000, tcp[2] * 1000],
      workspace,
      dynamics,
      peakTorqueNm: Math.abs(peak?.gravityTorqueNm ?? 0),
      peakTorqueJoint: peak?.jointName ?? '—',
      workspaceSvg,
      urdfXml,
      mjcfXml,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      robotName: preset.robot.name,
      tcpPosMM: [0, 0, 0],
      workspace: null,
      dynamics: null,
      peakTorqueNm: 0,
      peakTorqueJoint: '—',
      workspaceSvg: '',
      urdfXml: '',
      mjcfXml: '',
    };
  }
}
