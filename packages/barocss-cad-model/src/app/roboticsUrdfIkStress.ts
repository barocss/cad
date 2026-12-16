import { booleanAnalytic, extrudeProfileWithHoles, transformBrep, type Brep } from '@barocss/cad';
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
import { faceTableOf } from '../assembly/faces';
import { BASE, type FaceTable, type Mate } from '../assembly/mates';
import type { PartInstance, StudioDoc } from '../doc/types';
import type { RobotSettings } from '../robot/joints';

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

/** Builds a Z-axis cylinder clipped flat at `y = yFlatMM` (`0 < yFlatMM < radiusMM`). */
function makeDCylinderZMM(
  id: string,
  radiusMM: number,
  yFlatMM: number,
  z0MM: number,
  heightMM: number,
): Brep {
  const xHalf = Math.sqrt(radiusMM * radiusMM - yFlatMM * yFlatMM);
  return extrudeProfileWithHoles({
    id,
    outer: [
      { kind: 'line', start: [xHalf, yFlatMM] },
      { kind: 'arc', start: [-xHalf, yFlatMM], center: [0, 0], direction: 'ccw' },
      { kind: 'arc', start: [0, -radiusMM], center: [0, 0], direction: 'ccw' },
    ],
    from: z0MM,
    height: heightMM,
  });
}

/** Builds an X-axis cylinder clipped flat at `y = yFlatMM`, spanning X in [x0MM, x0MM + lengthMM]. */
function makeDCylinderXMM(
  id: string,
  radiusMM: number,
  yFlatMM: number,
  x0MM: number,
  lengthMM: number,
): Brep {
  const zCyl = makeDCylinderZMM(id, radiusMM, yFlatMM, x0MM, lengthMM);
  return transformBrep(zCyl, {
    matrix: [0, 0, 1, 0, 1, 0, -1, 0, 0],
    offset: [0, 0, 0],
  });
}

/** Builds a Y-axis cylinder centered at `(xCenterMM, *, zCenterMM)` spanning Y in [y0MM, y0MM + lengthMM]. */
function makeCylinderYMM(
  id: string,
  radiusMM: number,
  xCenterMM: number,
  zCenterMM: number,
  y0MM: number,
  lengthMM: number,
): Brep {
  const flat = extrudeProfileWithHoles({
    id,
    outer: [
      { kind: 'arc', start: [xCenterMM + radiusMM, -zCenterMM], center: [xCenterMM, -zCenterMM], direction: 'ccw' },
      { kind: 'arc', start: [xCenterMM - radiusMM, -zCenterMM], center: [xCenterMM, -zCenterMM], direction: 'ccw' },
    ],
    from: y0MM,
    height: lengthMM,
  });
  return transformBrep(flat, {
    matrix: [1, 0, 0, 0, 0, 1, 0, -1, 0],
    offset: [0, 0, 0],
  });
}

/**
 * Builds a rounded-proximal, flat-distal arm link B-Rep (mm) spanning X in [-hubRadiusMM, lengthMM]
 * with semi-circular proximal hub at x=0 and planar mounting face at x=lengthMM, thickness along Y.
 */
function makeFlatTipArmYMM(
  id: string,
  lengthMM: number,
  hubRadiusMM: number,
  yMinMM: number,
  yMaxMM: number,
): Brep {
  const r = hubRadiusMM;
  const flat = extrudeProfileWithHoles({
    id,
    outer: [
      { kind: 'line', start: [0, -r] },
      { kind: 'line', start: [lengthMM, -r] },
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

function withUniqueFaceNames(brep: Brep, prefix: string): Brep {
  return {
    ...brep,
    faces: brep.faces.map((f, idx) => ({ ...f, name: `${prefix}.f${idx}` })),
  };
}

function getIndustrial6DofRobotBundle() {
  if (cachedRobotBundle) return cachedRobotBundle;

  // 7 watertight, flush-connected, zero-interference 3D B-Rep link solids (mm) with machined
  // coaxial bores & planar mounting faces at every joint interface (j1..j6) (#4409 / ASM-02).
  const turretBody = makeDCylinderZMM('arm_turret', 72, 66, 0, 145);
  const turretBore = makeCylinderYMM('arm_turret_bore', 18, 0, 105, 10, 70);
  const link1Brep = withUniqueFaceNames(booleanAnalytic(turretBody, turretBore, 'difference'), 'arm_turret');

  const forearmBody = makeFlatTipArmYMM('arm_forearm', 320, 36, -22, 26);
  const forearmWristBore = makeCylinderXMM('arm_forearm_bore', 12, 270, 60);
  const link3Brep = withUniqueFaceNames(booleanAnalytic(forearmBody, forearmWristBore, 'difference'), 'arm_forearm');

  const wristRollBody = makeDCylinderXMM('arm_wrist_roll', 28, 24, 0, 131);
  const wristRollBore = makeCylinderYMM('arm_wrist_roll_bore', 10, 105, 0, 0, 36);
  const link4Brep = withUniqueFaceNames(booleanAnalytic(wristRollBody, wristRollBore, 'difference'), 'arm_wrist_roll');

  const wristPitchBody = makeFlatTipArmYMM('arm_wrist_pitch', 82, 26, -22, 22);
  const wristPitchBore = makeCylinderXMM('arm_wrist_pitch_bore', 10, 48, 44);
  const link5Brep = withUniqueFaceNames(booleanAnalytic(wristPitchBody, wristPitchBore, 'difference'), 'arm_wrist_pitch');

  const linkBreps: LinkBrepAsset[] = [
    // Pedestal base sitting firmly on z = 0..150 mm
    { linkName: 'base_link', densityGPerCm3: 7.85, localBrep: makeCylinderZMM('arm_base', 100, 0, 150) },
    // Waist turret flush on base_link (z = 0..145 mm) with flat +Y shoulder cheek at y = 66 mm
    { linkName: 'link1', densityGPerCm3: 2.7, localBrep: link1Brep },
    // Upper arm rounded stadium link (0..380 mm, R=44 mm, flush seated against turret cheek at y = 66 mm)
    { linkName: 'link2', densityGPerCm3: 2.7, localBrep: makeStadiumArmYMM('arm_upper', 380, 44, -22, 26) },
    // Forearm link (0..320 mm, R=36 mm proximal hub, flat distal face at x = 320 mm, flush against link2)
    { linkName: 'link3', densityGPerCm3: 2.7, localBrep: link3Brep },
    // Wrist-roll barrel aligned along +X (0..131 mm, R=28 mm, flat +Y pitch cheek at y = 24 mm)
    { linkName: 'link4', densityGPerCm3: 2.7, localBrep: link4Brep },
    // Wrist-pitch link (0..82 mm, R=26 mm proximal hub, flat distal face at x = 82 mm, flush on link4 cheek)
    { linkName: 'link5', densityGPerCm3: 2.7, localBrep: link5Brep },
    // Tool flange / end-effector cylinder aligned along +X (0..52 mm, R=24 mm): flush seated on link5 face
    { linkName: 'tcp', densityGPerCm3: 7.85, localBrep: makeCylinderXMM('arm_tcp_flange', 24, 0, 52) },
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
      { name: 'j2', type: 'revolute', parent: 'link1', child: 'link2', origin: { xyz: [0, 0.088, 0.105] }, axis: [0, 1, 0], limit: { lower: -2.2, upper: 2.2, effort: 240, velocity: 2.5 } },
      { name: 'j3', type: 'revolute', parent: 'link2', child: 'link3', origin: { xyz: [0.38, -0.048, 0] }, axis: [0, 1, 0], limit: { lower: -2.4, upper: 2.4, effort: 160, velocity: 3.0 } },
      { name: 'j4', type: 'revolute', parent: 'link3', child: 'link4', origin: { xyz: [0.32, 0, 0] }, axis: [1, 0, 0], limit: { lower: -3.14, upper: 3.14, effort: 80, velocity: 4.0 } },
      { name: 'j5', type: 'revolute', parent: 'link4', child: 'link5', origin: { xyz: [0.105, 0.046, 0] }, axis: [0, 1, 0], limit: { lower: -2.2, upper: 2.2, effort: 60, velocity: 4.0 } },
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

function makeLinkPartDoc(linkName: string, brep: Brep): StudioDoc {
  return {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: 1,
    units: 'mm',
    parameters: {},
    nodes: [
      {
        kind: 'base-feature',
        id: 'n0',
        name: linkName,
        brep,
        units: 'mm',
      },
    ],
    outputs: {
      [linkName]: { node: 0, side: 'solid' },
    },
  };
}

function findPlanarFace(
  table: FaceTable,
  normal: readonly [number, number, number],
  planeCoord: number,
  label: string,
): string {
  for (const [name, face] of Object.entries(table)) {
    if (name.startsWith('origin:') || face.kind !== 'plane') continue;
    const ndot = face.normal[0] * normal[0] + face.normal[1] * normal[1] + face.normal[2] * normal[2];
    if (ndot < 0.999) continue;
    const coord = face.point[0] * normal[0] + face.point[1] * normal[1] + face.point[2] * normal[2];
    if (Math.abs(coord - planeCoord) < 0.5) return name;
  }
  throw new Error(`6-DOF robot assembly fixture: missing planar face ${label}`);
}

function findCylinderFace(
  table: FaceTable,
  axis: readonly [number, number, number],
  pointOnAxis: readonly [number, number, number],
  radiusMM: number,
  label: string,
): string {
  for (const [name, face] of Object.entries(table)) {
    if (face.kind !== 'cylinder') continue;
    const adot = Math.abs(face.axis[0] * axis[0] + face.axis[1] * axis[1] + face.axis[2] * axis[2]);
    if (adot < 0.999) continue;
    if (Math.abs(face.radius - radiusMM) > 0.5) continue;
    const dx = face.point[0] - pointOnAxis[0];
    const dy = face.point[1] - pointOnAxis[1];
    const dz = face.point[2] - pointOnAxis[2];
    const proj = dx * axis[0] + dy * axis[1] + dz * axis[2];
    const perp = Math.hypot(dx - proj * axis[0], dy - proj * axis[1], dz - proj * axis[2]);
    if (perp < 0.5) return name;
  }
  throw new Error(`6-DOF robot assembly fixture: missing cylindrical face ${label}; keys: ${JSON.stringify(Object.keys(table))}`);
}

/**
 * Builds a live 7-link articulated 6-DOF industrial robot arm assembly StudioDoc
 * with real 6-axis revolute mates (`concentric` + `coincident`), rated joint limits,
 * demo motion, and zero initial B-Rep interference (#4409 / ASM-02).
 */
export function buildRoboticsArmStudioDoc(
  _preset: RobotPosePreset = ROBOT_POSE_PRESETS[0],
): StudioDoc {
  const bundle = getIndustrial6DofRobotBundle();
  const baseDoc = makeLinkPartDoc(bundle.linkBreps[0].linkName, bundle.linkBreps[0].localBrep);

  // Home world origins (mm) matching exact chain kinematics in bundle.robot.joints (zero pose)
  const homeOrigins: Record<string, [number, number, number]> = {
    link1: [0, 0, 150],
    link2: [0, 88, 255],
    link3: [380, 40, 255],
    link4: [700, 40, 255],
    link5: [805, 86, 255],
    tcp: [887, 86, 255],
  };

  const partDocs = new Map<string, StudioDoc>([[BASE, baseDoc]]);
  const instances: PartInstance[] = [];
  for (let i = 1; i < bundle.linkBreps.length; i++) {
    const asset = bundle.linkBreps[i];
    const pDoc = makeLinkPartDoc(asset.linkName, asset.localBrep);
    partDocs.set(asset.linkName, pDoc);
    instances.push({
      id: asset.linkName,
      name: asset.linkName,
      doc: pDoc,
      position: homeOrigins[asset.linkName],
      rotation: [0, 0, 0],
    });
  }

  const tables = new Map<string, FaceTable>();
  for (const [id, d] of partDocs) tables.set(id, faceTableOf(d));

  const turning = (id: string, a: string, ha: string, fa: string, b: string, hb: string, fb: string): Mate[] => [
    { id: `${id}c`, kind: 'concentric', a: { part: a, face: ha }, b: { part: b, face: hb } },
    { id: `${id}f`, kind: 'coincident', a: { part: a, face: fa }, b: { part: b, face: fb } },
  ];

  const tBase = tables.get(BASE)!;
  const t1 = tables.get('link1')!;
  const t2 = tables.get('link2')!;
  const t3 = tables.get('link3')!;
  const t4 = tables.get('link4')!;
  const t5 = tables.get('link5')!;
  const tTcp = tables.get('tcp')!;

  const mates: Mate[] = [
    ...turning(
      'j1',
      BASE,
      findCylinderFace(tBase, [0, 0, 1], [0, 0, 0], 100, 'base_link Z cyl'),
      findPlanarFace(tBase, [0, 0, 1], 150, 'base_link +Z top'),
      'link1',
      findCylinderFace(t1, [0, 0, 1], [0, 0, 0], 72, 'link1 Z cyl'),
      findPlanarFace(t1, [0, 0, -1], 0, 'link1 -Z bottom'),
    ),
    ...turning(
      'j2',
      'link1',
      findCylinderFace(t1, [0, 1, 0], [0, 0, 105], 18, 'link1 Y shoulder bore'),
      findPlanarFace(t1, [0, 1, 0], 66, 'link1 +Y cheek'),
      'link2',
      findCylinderFace(t2, [0, 1, 0], [0, 0, 0], 44, 'link2 proximal Y hub'),
      findPlanarFace(t2, [0, -1, 0], 22, 'link2 -Y face'),
    ),
    ...turning(
      'j3',
      'link2',
      findCylinderFace(t2, [0, 1, 0], [380, 0, 0], 44, 'link2 distal Y hub'),
      findPlanarFace(t2, [0, -1, 0], 22, 'link2 -Y face'),
      'link3',
      findCylinderFace(t3, [0, 1, 0], [0, 0, 0], 36, 'link3 proximal Y hub'),
      findPlanarFace(t3, [0, 1, 0], 26, 'link3 +Y face'),
    ),
    ...turning(
      'j4',
      'link3',
      findCylinderFace(t3, [1, 0, 0], [320, 0, 0], 12, 'link3 distal X bore'),
      findPlanarFace(t3, [1, 0, 0], 320, 'link3 +X distal face'),
      'link4',
      findCylinderFace(t4, [1, 0, 0], [0, 0, 0], 28, 'link4 X barrel'),
      findPlanarFace(t4, [-1, 0, 0], 0, 'link4 -X face'),
    ),
    ...turning(
      'j5',
      'link4',
      findCylinderFace(t4, [0, 1, 0], [105, 0, 0], 10, 'link4 Y pitch bore'),
      findPlanarFace(t4, [0, 1, 0], 24, 'link4 +Y cheek'),
      'link5',
      findCylinderFace(t5, [0, 1, 0], [0, 0, 0], 26, 'link5 proximal Y hub'),
      findPlanarFace(t5, [0, -1, 0], 22, 'link5 -Y face'),
    ),
    ...turning(
      'j6',
      'link5',
      findCylinderFace(t5, [1, 0, 0], [82, 0, 0], 10, 'link5 distal X bore'),
      findPlanarFace(t5, [1, 0, 0], 82, 'link5 +X distal face'),
      'tcp',
      findCylinderFace(tTcp, [1, 0, 0], [0, 0, 0], 24, 'tcp X flange'),
      findPlanarFace(tTcp, [-1, 0, 0], 0, 'tcp -X face'),
    ),
  ];

  const RAD2DEG = 180 / Math.PI;
  const jointSettings: NonNullable<RobotSettings['joints']> = {};
  const pairKeys = [
    ['base~link1', 0],
    ['link1~link2', 1],
    ['link2~link3', 2],
    ['link3~link4', 3],
    ['link4~link5', 4],
    ['link5~tcp', 5],
  ] as const;
  for (const [key, idx] of pairKeys) {
    const lim = bundle.robot.joints[idx].limit!;
    jointSettings[key] = {
      lower: Math.round(lim.lower * RAD2DEG),
      upper: Math.round(lim.upper * RAD2DEG),
      effort: Math.round((lim.effort ?? 40) * 1000), // N·m -> N·mm
      velocity: Math.round((lim.velocity ?? 2.5) * RAD2DEG), // rad/s -> deg/s
    };
  }

  const robot: RobotSettings = {
    version: 1,
    joints: jointSettings,
    motions: [
      {
        name: 'pick-and-place',
        path: {
          waypoints: [
            {},
            { 'base~link1': 20, 'link1~link2': -30, 'link2~link3': 45, 'link3~link4': 15, 'link4~link5': 25, 'link5~tcp': 10 },
            { 'base~link1': -40, 'link1~link2': -25, 'link2~link3': 55, 'link3~link4': -20, 'link4~link5': 35, 'link5~tcp': -25 },
            {},
          ],
          profile: 'trapezoid',
          limits: { default: { velocity: 90, acceleration: 180 } },
        },
      },
    ],
  };

  return {
    ...baseDoc,
    instances,
    mates,
    robot,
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
