export type SimVec3 = readonly [number, number, number];

export type SimJointKind = 'fixed' | 'revolute' | 'prismatic';

export interface SimInertia {
  readonly massKg: number;
  readonly com: SimVec3;
  readonly ixx: number;
  readonly iyy: number;
  readonly izz: number;
  readonly ixy?: number;
  readonly ixz?: number;
  readonly iyz?: number;
}

export interface SimLinkSpec {
  readonly name: string;
  readonly inertia: SimInertia;
  readonly meshPath?: string;
}

export interface SimJointSpec {
  readonly name: string;
  readonly kind: SimJointKind;
  readonly parent: string;
  readonly child: string;
  readonly origin?: SimVec3;
  readonly axis?: SimVec3;
  readonly lowerLimit?: number;
  readonly upperLimit?: number;
  readonly damping?: number;
}

export interface SimRobotAssembly {
  readonly name: string;
  readonly links: readonly SimLinkSpec[];
  readonly joints: readonly SimJointSpec[];
}

export interface Sim2RealBundle {
  readonly usda: string;
  readonly mjcf: string;
  readonly urdf: string;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sanitizeUsdIdent(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9_]/g, '_');
  return /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned;
}

function fmt(n: number): string {
  return Number.isFinite(n) ? Number(n.toFixed(6)).toString() : '0';
}

function fmtVec3(v: SimVec3): string {
  return `${fmt(v[0])} ${fmt(v[1])} ${fmt(v[2])}`;
}

function validateRobot(robot: SimRobotAssembly): void {
  if (!robot.name || !robot.name.trim()) {
    throw new RangeError('robot.name must be non-empty');
  }
  if (robot.links.length === 0) {
    throw new RangeError('robot.links must contain at least one link');
  }
  const linkNames = new Set<string>();
  for (const link of robot.links) {
    if (!link.name || !link.name.trim()) {
      throw new RangeError('link name must be non-empty');
    }
    if (linkNames.has(link.name)) {
      throw new RangeError(`duplicate link name: ${link.name}`);
    }
    if (!Number.isFinite(link.inertia.massKg) || !(link.inertia.massKg > 0)) {
      throw new RangeError(`link "${link.name}" massKg must be finite and positive`);
    }
    if (
      !Number.isFinite(link.inertia.ixx)
      || !Number.isFinite(link.inertia.iyy)
      || !Number.isFinite(link.inertia.izz)
      || link.inertia.ixx < 0
      || link.inertia.iyy < 0
      || link.inertia.izz < 0
    ) {
      throw new RangeError(`link "${link.name}" principal inertias must be finite and non-negative`);
    }
    linkNames.add(link.name);
  }
  const jointNames = new Set<string>();
  for (const joint of robot.joints) {
    if (!joint.name || !joint.name.trim()) {
      throw new RangeError('joint name must be non-empty');
    }
    if (jointNames.has(joint.name)) {
      throw new RangeError(`duplicate joint name: ${joint.name}`);
    }
    if (!linkNames.has(joint.parent) || !linkNames.has(joint.child)) {
      throw new RangeError(`joint "${joint.name}" references unknown link (${joint.parent} -> ${joint.child})`);
    }
    if (joint.kind !== 'fixed' && joint.kind !== 'revolute' && joint.kind !== 'prismatic') {
      throw new RangeError(`unsupported joint kind "${String(joint.kind)}"`);
    }
    jointNames.add(joint.name);
  }
}

/**
 * Exports an articulated assembly as an OpenUSD (.usda) scene with UsdPhysics APIs.
 */
export function exportOpenUsdPhysics(robot: SimRobotAssembly): string {
  validateRobot(robot);
  const rootId = sanitizeUsdIdent(robot.name);
  const lines: string[] = [
    '#usda 1.0',
    '(',
    `    defaultPrim = "${rootId}"`,
    '    upAxis = "Z"',
    '    metersPerUnit = 1.0',
    ')',
    '',
    `def Xform "${rootId}" (`,
    '    prepend apiSchemas = ["PhysicsArticulationRootAPI"]',
    ')',
    '{',
  ];

  for (const link of robot.links) {
    const lid = sanitizeUsdIdent(link.name);
    const { massKg, com, ixx, iyy, izz } = link.inertia;
    lines.push(
      `    def Xform "${lid}" (`,
      '        prepend apiSchemas = ["PhysicsRigidBodyAPI", "PhysicsMassAPI"]',
      '    )',
      '    {',
      `        float physics:mass = ${fmt(massKg)}`,
      `        point3f physics:centerOfMass = (${fmt(com[0])}, ${fmt(com[1])}, ${fmt(com[2])})`,
      `        float3 physics:diagonalInertia = (${fmt(ixx)}, ${fmt(iyy)}, ${fmt(izz)})`,
      '    }',
    );
  }

  for (const joint of robot.joints) {
    const jid = sanitizeUsdIdent(joint.name);
    const pid = sanitizeUsdIdent(joint.parent);
    const cid = sanitizeUsdIdent(joint.child);
    const usdType =
      joint.kind === 'revolute'
        ? 'PhysicsRevoluteJoint'
        : joint.kind === 'prismatic'
          ? 'PhysicsPrismaticJoint'
          : 'PhysicsFixedJoint';
    const origin = joint.origin ?? [0, 0, 0];
    lines.push(
      `    def ${usdType} "${jid}"`,
      '    {',
      `        rel physics:body0 = </${rootId}/${pid}>`,
      `        rel physics:body1 = </${rootId}/${cid}>`,
      `        point3f physics:localPos0 = (${fmt(origin[0])}, ${fmt(origin[1])}, ${fmt(origin[2])})`,
    );
    if (joint.kind !== 'fixed') {
      const axis = joint.axis ?? [0, 0, 1];
      const dominant =
        Math.abs(axis[0]) >= Math.abs(axis[1]) && Math.abs(axis[0]) >= Math.abs(axis[2])
          ? 'X'
          : Math.abs(axis[1]) >= Math.abs(axis[2])
            ? 'Y'
            : 'Z';
      lines.push(`        uniform token physics:axis = "${dominant}"`);
      if (joint.lowerLimit !== undefined) {
        lines.push(`        float physics:lowerLimit = ${fmt(joint.lowerLimit)}`);
      }
      if (joint.upperLimit !== undefined) {
        lines.push(`        float physics:upperLimit = ${fmt(joint.upperLimit)}`);
      }
    }
    lines.push('    }');
  }

  lines.push('}');
  return lines.join('\n');
}

/**
 * Exports an articulated assembly as a MuJoCo MJCF XML document.
 */
export function exportMujocoMjcf(robot: SimRobotAssembly): string {
  validateRobot(robot);
  const lines: string[] = [
    `<mujoco model="${escapeXml(robot.name)}">`,
    '  <compiler angle="radian" />',
    '  <worldbody>',
  ];

  for (const link of robot.links) {
    const { massKg, com, ixx, iyy, izz } = link.inertia;
    const joint = robot.joints.find(j => j.child === link.name);
    const pos = joint?.origin ?? [0, 0, 0];
    lines.push(
      `    <body name="${escapeXml(link.name)}" pos="${fmtVec3(pos)}">`,
      `      <inertial pos="${fmtVec3(com)}" mass="${fmt(massKg)}" diaginertia="${fmt(ixx)} ${fmt(iyy)} ${fmt(izz)}" />`,
    );
    if (joint && joint.kind !== 'fixed') {
      const mjType = joint.kind === 'revolute' ? 'hinge' : 'slide';
      const axis = joint.axis ?? [0, 0, 1];
      const attrs = [
        `name="${escapeXml(joint.name)}"`,
        `type="${mjType}"`,
        `axis="${fmtVec3(axis)}"`,
      ];
      if (joint.lowerLimit !== undefined && joint.upperLimit !== undefined) {
        attrs.push(`limited="true" range="${fmt(joint.lowerLimit)} ${fmt(joint.upperLimit)}"`);
      }
      if (joint.damping !== undefined) {
        attrs.push(`damping="${fmt(joint.damping)}"`);
      }
      lines.push(`      <joint ${attrs.join(' ')} />`);
    }
    if (link.meshPath) {
      lines.push(`      <geom type="mesh" mesh="${escapeXml(link.meshPath)}" />`);
    }
    lines.push('    </body>');
  }

  lines.push('  </worldbody>', '</mujoco>');
  return lines.join('\n');
}

/**
 * Exports an articulated assembly as a ROS2 URDF XML document.
 */
export function exportRos2Urdf(robot: SimRobotAssembly): string {
  validateRobot(robot);
  const lines: string[] = [`<robot name="${escapeXml(robot.name)}">`];

  for (const link of robot.links) {
    const { massKg, com, ixx, iyy, izz, ixy = 0, ixz = 0, iyz = 0 } = link.inertia;
    lines.push(
      `  <link name="${escapeXml(link.name)}">`,
      '    <inertial>',
      `      <origin xyz="${fmtVec3(com)}" rpy="0 0 0" />`,
      `      <mass value="${fmt(massKg)}" />`,
      `      <inertia ixx="${fmt(ixx)}" ixy="${fmt(ixy)}" ixz="${fmt(ixz)}" iyy="${fmt(iyy)}" iyz="${fmt(iyz)}" izz="${fmt(izz)}" />`,
      '    </inertial>',
    );
    if (link.meshPath) {
      lines.push(
        '    <visual>',
        `      <geometry><mesh filename="${escapeXml(link.meshPath)}" /></geometry>`,
        '    </visual>',
      );
    }
    lines.push('  </link>');
  }

  for (const joint of robot.joints) {
    const origin = joint.origin ?? [0, 0, 0];
    lines.push(
      `  <joint name="${escapeXml(joint.name)}" type="${joint.kind}">`,
      `    <parent link="${escapeXml(joint.parent)}" />`,
      `    <child link="${escapeXml(joint.child)}" />`,
      `    <origin xyz="${fmtVec3(origin)}" rpy="0 0 0" />`,
    );
    if (joint.kind !== 'fixed') {
      const axis = joint.axis ?? [0, 0, 1];
      lines.push(`    <axis xyz="${fmtVec3(axis)}" />`);
      if (joint.lowerLimit !== undefined && joint.upperLimit !== undefined) {
        lines.push(
          `    <limit lower="${fmt(joint.lowerLimit)}" upper="${fmt(joint.upperLimit)}" effort="100" velocity="2" />`,
        );
      }
      if (joint.damping !== undefined) {
        lines.push(`    <dynamics damping="${fmt(joint.damping)}" />`);
      }
    }
    lines.push('  </joint>');
  }

  lines.push('</robot>');
  return lines.join('\n');
}

/**
 * Exports OpenUSD UsdPhysics (.usda), MuJoCo MJCF, and ROS2 URDF assets together.
 */
export function exportSim2RealBundle(robot: SimRobotAssembly): Sim2RealBundle {
  return {
    usda: exportOpenUsdPhysics(robot),
    mjcf: exportMujocoMjcf(robot),
    urdf: exportRos2Urdf(robot),
  };
}
