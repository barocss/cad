import { extrudeProfileWithHoles, transformBrep, type Brep } from '@barocss/cad';
import {
  analyzeRobotSelfCollisionAndTorque,
  computeUrdfInertialFromBrep,
  exportMjcfXml,
  exportUrdfXml,
  parseMjcfInertials,
  parseUrdfXml,
  renderWorkspaceManipulabilitySvg,
  sampleWorkspaceManipulability,
  solveForwardKinematics,
  solveInverseKinematics,
  type RobotDynamicsAudit,
  type RobotIkResult,
  type RobotVec3,
  type UrdfRobotModel,
  type WorkspaceManipulabilityReport,
} from '@barocss/cad-cae';
import type { StudioDoc } from '../doc/types';

export type RobotPosePresetId = 'home-ready' | 'pick-station' | 'place-pallet' | 'high-inspect';

export interface RobotPosePreset {
  readonly id: RobotPosePresetId;
  readonly label: string;
  readonly seedJoints: Readonly<Record<string, number>>;
  readonly targetJoints: Readonly<Record<string, number>>;
}

export const ROBOT_POSE_PRESETS: readonly RobotPosePreset[] = [
  {
    id: 'home-ready',
    label: 'Home Ready',
    seedJoints: { j1: 0.1, j2: -0.55, j3: 0.75, j4: 0.0, j5: -0.2, j6: 0.0 },
    targetJoints: { j1: 0.35, j2: -0.85, j3: 1.15, j4: 0.2, j5: 0.45, j6: 0.15 },
  },
  {
    id: 'pick-station',
    label: 'Pick Station',
    seedJoints: { j1: 0.4, j2: -0.45, j3: 0.85, j4: 0.1, j5: 0.3, j6: 0.0 },
    targetJoints: { j1: 0.65, j2: -0.48, j3: 1.05, j4: -0.25, j5: 0.82, j6: 0.35 },
  },
  {
    id: 'place-pallet',
    label: 'Place Pallet',
    seedJoints: { j1: -0.4, j2: -0.5, j3: 0.8, j4: 0.0, j5: 0.3, j6: 0.0 },
    targetJoints: { j1: -0.78, j2: -0.52, j3: 1.12, j4: 0.32, j5: 0.68, j6: -0.45 },
  },
  {
    id: 'high-inspect',
    label: 'High Inspection',
    seedJoints: { j1: 0.0, j2: -0.85, j3: 0.45, j4: 0.0, j5: -0.1, j6: 0.0 },
    targetJoints: { j1: 0.12, j2: -1.12, j3: 0.65, j4: -0.18, j5: -0.35, j6: 0.22 },
  },
];

/** Builds a Z-axis rational NURBS cylinder B-Rep (mm). */
function makeCylinderZMM(id: string, radiusMM: number, z0MM: number, heightMM: number): Brep {
  return extrudeProfileWithHoles({
    id,
    outer: [
      { kind: 'arc', start: [radiusMM, 0], center: [0, 0], direction: 'ccw' },
      { kind: 'arc', start: [-radiusMM, 0], center: [0, 0], direction: 'ccw' },
    ],
    from: z0MM,
    height: heightMM,
  });
}

/** Builds an X-axis rational NURBS cylinder B-Rep (mm) spanning [x0MM, x0MM + lengthMM]. */
function makeCylinderXMM(id: string, radiusMM: number, x0MM: number, lengthMM: number): Brep {
  // Build along +Z in [x0MM, x0MM + lengthMM], then rotate +90° about Y: (x, y, z) -> (z, y, -x)
  const zCyl = makeCylinderZMM(id, radiusMM, x0MM, lengthMM);
  return transformBrep(zCyl, {
    matrix: [0, 0, 1, 0, 1, 0, -1, 0, 0],
    offset: [0, 0, 0],
  });
}

/**
 * Builds a rounded-end stadium/capsule arm link B-Rep (mm) spanning X in [0, lengthMM]
 * with semi-circular joint hubs of radius `hubRadiusMM` centered at x=0 and x=lengthMM,
 * and thickness spanning Y in [yMinMM, yMaxMM] (pitch axis = Y).
 */
function makeStadiumArmYMM(
  id: string,
  lengthMM: number,
  hubRadiusMM: number,
  yMinMM: number,
  yMaxMM: number,
): Brep {
  const r = hubRadiusMM;
  // Build rounded stadium in XY plane extruded along Z in [yMinMM, yMaxMM],
  // then rotate -90° about X: (x, y, z) -> (x, z, -y) so thickness lies along +Y and hub radius lies in XZ.
  const flat = extrudeProfileWithHoles({
    id,
    outer: [
      { kind: 'line', start: [0, -r] },
      { kind: 'arc', start: [lengthMM, -r], center: [lengthMM, 0], direction: 'ccw' },
      { kind: 'line', start: [lengthMM, r] },
      { kind: 'arc', start: [0, r], center: [0, 0], direction: 'ccw' },
    ],
    from: yMinMM,
    height: yMaxMM - yMinMM,
  });
  return transformBrep(flat, {
    matrix: [1, 0, 0, 0, 0, 1, 0, -1, 0],
    offset: [0, 0, 0],
  });
}

interface LinkBrepAsset {
  readonly linkName: string;
  readonly densityGPerCm3: number;
  readonly localBrep: Brep;
}

let cachedRobotBundle: {
  readonly robot: UrdfRobotModel;
  readonly linkBreps: readonly LinkBrepAsset[];
  readonly workspace: WorkspaceManipulabilityReport;
  readonly urdfXml: string;
  readonly mjcfXml: string;
  readonly maxInertiaRoundTripErr: number;
  readonly nativeSiLinks: number;
} | null = null;

function getIndustrial6DofRobotBundle() {
  if (cachedRobotBundle) return cachedRobotBundle;

  // 7 watertight, flush-connected 3D B-Rep link solids (mm) with UR5e/industrial side-offset
  // shoulder & elbow stadium links and continuous X-axis coaxial wrist-roll + tool flange.
  const linkBreps: LinkBrepAsset[] = [
    // Pedestal base sitting firmly on z = 0..150 mm
    { linkName: 'base_link', densityGPerCm3: 7.85, localBrep: makeCylinderZMM('arm_base', 100, 0, 150) },
    // Waist turret flush on base_link (z = 0..145 mm)
    { linkName: 'link1', densityGPerCm3: 2.7, localBrep: makeCylinderZMM('arm_turret', 72, 0, 145) },
    // Upper arm rounded stadium link (0..380 mm, R=44 mm, flush seated against turret at y = -22 mm)
    { linkName: 'link2', densityGPerCm3: 2.7, localBrep: makeStadiumArmYMM('arm_upper', 380, 44, -22, 26) },
    // Forearm rounded stadium link (0..320 mm, R=36 mm, stepped flush inside elbow at y = -22..+26 mm)
    { linkName: 'link3', densityGPerCm3: 2.7, localBrep: makeStadiumArmYMM('arm_forearm', 320, 36, -22, 26) },
    // Wrist-roll barrel aligned along +X (12..105 mm, R=28 mm): bridges link3 hub to j5 with ZERO gap
    { linkName: 'link4', densityGPerCm3: 2.7, localBrep: makeCylinderXMM('arm_wrist_roll', 28, 12, 93) },
    // Wrist-pitch stadium clevis (0..82 mm, R=26 mm, y = -22..+22 mm): wraps j5 hub cleanly to j6
    { linkName: 'link5', densityGPerCm3: 2.7, localBrep: makeStadiumArmYMM('arm_wrist_pitch', 82, 26, -22, 22) },
    // Tool flange / end-effector cylinder aligned along +X (10..62 mm, R=24 mm): seated on link5 front hub
    { linkName: 'tcp', densityGPerCm3: 7.85, localBrep: makeCylinderXMM('arm_tcp_flange', 24, 10, 52) },
  ];

  let nativeSiLinks = 0;
  const links = linkBreps.map(asset => {
    const inr = computeUrdfInertialFromBrep(asset.localBrep, asset.densityGPerCm3);
    if (inr.siProvenance === 'native-si') nativeSiLinks += 1;
    return {
      name: asset.linkName,
      inertial: inr,
      visual: { geometry: { kind: 'mesh' as const, filename: `${asset.linkName}.stl` } },
    };
  });

  const robot: UrdfRobotModel = {
    name: 'barocss_6dof_industrial',
    links,
    joints: [
      { name: 'j1', type: 'revolute', parent: 'base_link', child: 'link1', origin: { xyz: [0, 0, 0.15] }, axis: [0, 0, 1], limit: { lower: -3.14, upper: 3.14, effort: 240, velocity: 2.5 } },
      { name: 'j2', type: 'revolute', parent: 'link1', child: 'link2', origin: { xyz: [0, 0.092, 0.105] }, axis: [0, 1, 0], limit: { lower: -2.2, upper: 2.2, effort: 240, velocity: 2.5 } },
      { name: 'j3', type: 'revolute', parent: 'link2', child: 'link3', origin: { xyz: [0.38, -0.048, 0] }, axis: [0, 1, 0], limit: { lower: -2.4, upper: 2.4, effort: 160, velocity: 3.0 } },
      { name: 'j4', type: 'revolute', parent: 'link3', child: 'link4', origin: { xyz: [0.32, 0, 0] }, axis: [1, 0, 0], limit: { lower: -3.14, upper: 3.14, effort: 80, velocity: 4.0 } },
      { name: 'j5', type: 'revolute', parent: 'link4', child: 'link5', origin: { xyz: [0.105, 0, 0] }, axis: [0, 1, 0], limit: { lower: -2.2, upper: 2.2, effort: 60, velocity: 4.0 } },
      { name: 'j6', type: 'revolute', parent: 'link5', child: 'tcp', origin: { xyz: [0.082, 0, 0] }, axis: [1, 0, 0], limit: { lower: -3.14, upper: 3.14, effort: 40, velocity: 5.0 } },
    ],
  };

  const urdfXml = exportUrdfXml(robot);
  const mjcfXml = exportMjcfXml(robot, { includeActuators: true });
  const parsedUrdf = parseUrdfXml(urdfXml);
  const parsedMjcf = parseMjcfInertials(mjcfXml);

  let maxErr = 0;
  for (let i = 0; i < robot.links.length; i++) {
    const src = robot.links[i].inertial!;
    const u = parsedUrdf.links[i].inertial!;
    const m = parsedMjcf[robot.links[i].name]!;
    for (const cand of [u, m]) {
      maxErr = Math.max(
        maxErr,
        Math.abs(cand.massKg - src.massKg),
        Math.abs((cand.ixx ?? 0) - (src.ixx ?? 0)),
        Math.abs((cand.iyy ?? 0) - (src.iyy ?? 0)),
        Math.abs((cand.izz ?? 0) - (src.izz ?? 0)),
        Math.abs((cand.ixy ?? 0) - (src.ixy ?? 0)),
        Math.abs((cand.ixz ?? 0) - (src.ixz ?? 0)),
        Math.abs((cand.iyz ?? 0) - (src.iyz ?? 0)),
      );
    }
  }

  const workspace = sampleWorkspaceManipulability(robot, 'tcp', 200, 1566);
  cachedRobotBundle = {
    robot,
    linkBreps,
    workspace,
    urdfXml,
    mjcfXml,
    maxInertiaRoundTripErr: maxErr,
    nativeSiLinks,
  };
  return cachedRobotBundle;
}

export interface RoboticsLiveSummary {
  readonly preset: RobotPosePreset;
  readonly ik: RobotIkResult;
  readonly ikSolveMs: number;
  readonly dynamics: RobotDynamicsAudit;
  readonly workspace: WorkspaceManipulabilityReport;
  readonly workspaceSvg: string;
  readonly maxInertiaRoundTripErr: number;
  readonly nativeSiLinks: number;
  readonly totalMassKg: number;
  readonly urdfByteLength: number;
  readonly mjcfByteLength: number;
}

export function evaluateRoboticsPresetLive(
  preset: RobotPosePreset = ROBOT_POSE_PRESETS[0],
): RoboticsLiveSummary {
  const bundle = getIndustrial6DofRobotBundle();
  const targetPose = solveForwardKinematics(bundle.robot, preset.targetJoints).linkPoses.tcp;
  const t0 = performance.now();
  const ik = solveInverseKinematics(
    bundle.robot,
    {
      endEffectorLink: 'tcp',
      position: targetPose.position,
      rotationRpyRad: targetPose.rotationRpyRad,
    },
    {
      initialJointPositions: preset.seedJoints,
      positionTol: 1e-5, // 0.01 mm (< 0.05 mm requirement)
      orientationTolRad: 5e-4,
      maxIterations: 120,
    },
  );
  const ikSolveMs = +(performance.now() - t0).toFixed(2);
  const dynamics = analyzeRobotSelfCollisionAndTorque(bundle.robot, ik.jointPositions, {
    linkRadiusM: 0.03,
    payloadKg: 2.5,
  });
  const workspaceSvg = renderWorkspaceManipulabilitySvg(
    bundle.robot,
    'tcp',
    ik.jointPositions,
    bundle.workspace,
    targetPose.position,
  );
  const totalMassKg = +bundle.robot.links.reduce((s, l) => s + (l.inertial?.massKg ?? 0), 0).toFixed(2);

  return {
    preset,
    ik,
    ikSolveMs,
    dynamics,
    workspace: bundle.workspace,
    workspaceSvg,
    maxInertiaRoundTripErr: bundle.maxInertiaRoundTripErr,
    nativeSiLinks: bundle.nativeSiLinks,
    totalMassKg,
    urdfByteLength: bundle.urdfXml.length,
    mjcfByteLength: bundle.mjcfXml.length,
  };
}

/**
 * Builds a live 7-body 3D B-Rep articulated 6-DOF industrial robot arm StudioDoc posed
 * directly at the solved IK joint configuration.
 */
export function buildRoboticsArmStudioDoc(
  preset: RobotPosePreset = ROBOT_POSE_PRESETS[0],
): StudioDoc {
  const bundle = getIndustrial6DofRobotBundle();
  const live = evaluateRoboticsPresetLive(preset);
  const fk = solveForwardKinematics(bundle.robot, live.ik.jointPositions);

  const nodes = bundle.linkBreps.map((asset, idx) => {
    const pose = fk.linkPoses[asset.linkName];
    const m = pose.transform;
    const posedBrep = transformBrep(asset.localBrep, {
      matrix: [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]],
      offset: [m[3] * 1000, m[7] * 1000, m[11] * 1000],
    });
    return {
      kind: 'base-feature' as const,
      id: `n${idx}`,
      name: asset.linkName,
      brep: posedBrep,
      units: 'mm' as const,
    };
  });

  const outputs: Record<string, { readonly node: number; readonly side: 'solid' }> = {};
  bundle.linkBreps.forEach((asset, idx) => {
    outputs[asset.linkName] = { node: idx, side: 'solid' };
  });

  return {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: nodes.length,
    units: 'mm',
    parameters: {},
    nodes,
    outputs,
  };
}

export interface RoboticsUrdfIkStressReport {
  readonly qualified: boolean;
  readonly posesConverged: number;
  readonly posesTotal: number;
  readonly maxPositionErrorMM: number;
  readonly maxOrientationErrorRad: number;
  readonly meanIkSolveMs: number;
  readonly maxInertiaRoundTripErr: number;
  readonly nativeSiLinks: number;
  readonly allSelfCollisionClear: boolean;
  readonly allWithinTorqueLimits: boolean;
  readonly negativeControlsPassed: number;
  readonly negativeControlsTotal: number;
  readonly summary: string;
}

export function runRoboticsUrdfIkStressSuite(): RoboticsUrdfIkStressReport {
  const bundle = getIndustrial6DofRobotBundle();
  let converged = 0;
  let maxPosErrMM = 0;
  let maxOriErrRad = 0;
  let sumMs = 0;
  let allClear = true;
  let allTorqueOk = true;

  for (const preset of ROBOT_POSE_PRESETS) {
    const res = evaluateRoboticsPresetLive(preset);
    if (res.ik.converged) converged += 1;
    maxPosErrMM = Math.max(maxPosErrMM, res.ik.positionError * 1000);
    maxOriErrRad = Math.max(maxOriErrRad, res.ik.orientationErrorRad);
    sumMs += res.ikSolveMs;
    if (!res.dynamics.selfCollisionClear) allClear = false;
    if (!res.dynamics.withinEffortLimits) allTorqueOk = false;
  }
  const meanIkSolveMs = +(sumMs / ROBOT_POSE_PRESETS.length).toFixed(2);

  // Negative controls (2 strict checks)
  let negPassed = 0;
  const negTotal = 2;

  // Neg 1: Unreachable target beyond max arm reach (2.2 m) refused by IK solver
  const unreachable = solveInverseKinematics(
    bundle.robot,
    { endEffectorLink: 'tcp', position: [2.2, 0.0, 0.5] as RobotVec3 },
    { positionTol: 1e-4, maxIterations: 80 },
  );
  if (!unreachable.converged && unreachable.positionError > 0.5) negPassed += 1;

  // Neg 2: Folded self-colliding posture caught by capsule clearance audit
  const folded = analyzeRobotSelfCollisionAndTorque(
    bundle.robot,
    { j1: 0, j2: 0.0, j3: 3.12, j4: 0, j5: 0, j6: 0 },
    { linkRadiusM: 0.05 },
  );
  if (!folded.selfCollisionClear && folded.minClearanceM < 0) negPassed += 1;

  const qualified =
    converged === ROBOT_POSE_PRESETS.length
    && maxPosErrMM < 0.05
    && maxOriErrRad < 1e-3
    && meanIkSolveMs < 16.6
    && bundle.maxInertiaRoundTripErr < 1e-6
    && bundle.nativeSiLinks === bundle.robot.links.length
    && allClear
    && allTorqueOk
    && negPassed === negTotal;

  return {
    qualified,
    posesConverged: converged,
    posesTotal: ROBOT_POSE_PRESETS.length,
    maxPositionErrorMM: +maxPosErrMM.toFixed(4),
    maxOrientationErrorRad: +maxOriErrRad.toFixed(6),
    meanIkSolveMs,
    maxInertiaRoundTripErr: bundle.maxInertiaRoundTripErr,
    nativeSiLinks: bundle.nativeSiLinks,
    allSelfCollisionClear: allClear,
    allWithinTorqueLimits: allTorqueOk,
    negativeControlsPassed: negPassed,
    negativeControlsTotal: negTotal,
    summary: `6-DOF IK ${converged}/${ROBOT_POSE_PRESETS.length} · max err ${maxPosErrMM.toFixed(4)} mm (<0.05) · ${meanIkSolveMs} ms (60fps) · URDF/MJCF err ${bundle.maxInertiaRoundTripErr.toExponential(1)} · ${negPassed}/${negTotal} refusals`,
  };
}
