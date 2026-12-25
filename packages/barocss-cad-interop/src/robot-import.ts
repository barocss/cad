// URDF robot importer, deterministic exporter, and round-trip verifier (#3717).
// Pure TypeScript with zero external dependencies so it runs cleanly across CLI, MCP, Studio, and tests.

export type ImportedRobotJointType = 'revolute' | 'prismatic' | 'fixed' | 'continuous';

export interface ImportedRobotVec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface ImportedRobotPose {
  readonly xyz: ImportedRobotVec3;
  readonly rpy: ImportedRobotVec3;
}

export interface ImportedRobotInertial {
  readonly massKg: number;
  readonly origin: ImportedRobotPose;
  readonly inertia: {
    readonly ixx: number;
    readonly ixy: number;
    readonly ixz: number;
    readonly iyy: number;
    readonly iyz: number;
    readonly izz: number;
  };
}

export interface ImportedRobotMeshRef {
  readonly kind: 'visual' | 'collision';
  readonly filename: string;
  readonly scale: ImportedRobotVec3;
  readonly origin: ImportedRobotPose;
}

export interface ImportedRobotLink {
  readonly name: string;
  readonly inertial?: ImportedRobotInertial;
  readonly meshes: readonly ImportedRobotMeshRef[];
}

export interface ImportedRobotJointLimit {
  readonly lower?: number;
  readonly upper?: number;
  readonly effort?: number;
  readonly velocity?: number;
}

export interface ImportedRobotJointMimic {
  readonly joint: string;
  readonly multiplier: number;
  readonly offset: number;
}

export interface ImportedRobotJoint {
  readonly name: string;
  readonly type: ImportedRobotJointType;
  readonly parent: string;
  readonly child: string;
  readonly origin: ImportedRobotPose;
  readonly axis: ImportedRobotVec3;
  readonly limit?: ImportedRobotJointLimit;
  readonly mimic?: ImportedRobotJointMimic;
}

export interface RobotImportNote {
  readonly kind: 'unsupported_element' | 'mesh_reference' | 'missing_attribute' | 'unknown_joint_type';
  readonly element: string;
  readonly message: string;
}

export interface ImportedRobotModel {
  readonly format: 'urdf';
  readonly name: string;
  readonly meshMode: 'reference';
  readonly rootLink: string | null;
  readonly links: readonly ImportedRobotLink[];
  readonly joints: readonly ImportedRobotJoint[];
  readonly notes: readonly RobotImportNote[];
}

export interface UrdfRoundTripReport {
  readonly ok: boolean;
  readonly maxError: number;
  readonly linkCountMatch: boolean;
  readonly jointCountMatch: boolean;
  readonly mismatches: readonly string[];
}

const ZERO_VEC: ImportedRobotVec3 = { x: 0, y: 0, z: 0 };
const ONE_VEC: ImportedRobotVec3 = { x: 1, y: 1, z: 1 };
const DEFAULT_AXIS: ImportedRobotVec3 = { x: 1, y: 0, z: 0 };
const DEFAULT_POSE: ImportedRobotPose = { xyz: ZERO_VEC, rpy: ZERO_VEC };

const SUPPORTED_JOINT_TYPES: ReadonlySet<string> = new Set([
  'revolute',
  'prismatic',
  'fixed',
  'continuous',
]);

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescapeXmlAttr(value: string): string {
  return value
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

function readAttr(attrs: string, name: string): string | undefined {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = re.exec(attrs);
  const raw = m ? (m[1] ?? m[2]) : undefined;
  return raw !== undefined ? unescapeXmlAttr(raw) : undefined;
}

function parseVec3(raw: string | undefined, fallback: ImportedRobotVec3): ImportedRobotVec3 {
  if (!raw) return fallback;
  const parts = raw.trim().split(/\s+/).map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return fallback;
  return { x: parts[0], y: parts[1], z: parts[2] };
}

function parseNum(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function parseOrigin(block: string): ImportedRobotPose {
  const m = /<origin\b([^>]*)\/?\s*>/i.exec(block);
  if (!m) return DEFAULT_POSE;
  return {
    xyz: parseVec3(readAttr(m[1], 'xyz'), ZERO_VEC),
    rpy: parseVec3(readAttr(m[1], 'rpy'), ZERO_VEC),
  };
}

function parseInertial(linkBlock: string): ImportedRobotInertial | undefined {
  const m = /<inertial\b[^>]*>([\s\S]*?)<\/inertial>/i.exec(linkBlock);
  if (!m) return undefined;
  const body = m[1];
  const massMatch = /<mass\b([^>]*)\/?\s*>/i.exec(body);
  const massKg = massMatch ? (parseNum(readAttr(massMatch[1], 'value')) ?? 0) : 0;
  const inertiaMatch = /<inertia\b([^>]*)\/?\s*>/i.exec(body);
  const ia = inertiaMatch ? inertiaMatch[1] : '';
  return {
    massKg,
    origin: parseOrigin(body),
    inertia: {
      ixx: parseNum(readAttr(ia, 'ixx')) ?? 0,
      ixy: parseNum(readAttr(ia, 'ixy')) ?? 0,
      ixz: parseNum(readAttr(ia, 'ixz')) ?? 0,
      iyy: parseNum(readAttr(ia, 'iyy')) ?? 0,
      iyz: parseNum(readAttr(ia, 'iyz')) ?? 0,
      izz: parseNum(readAttr(ia, 'izz')) ?? 0,
    },
  };
}

function parseMeshRefs(
  linkBlock: string,
  linkName: string,
  notes: RobotImportNote[],
): ImportedRobotMeshRef[] {
  const refs: ImportedRobotMeshRef[] = [];
  for (const kind of ['visual', 'collision'] as const) {
    const re = new RegExp(`<${kind}\\b[^>]*>([\\s\\S]*?)<\\/${kind}>`, 'gi');
    let match: RegExpExecArray | null;
    while ((match = re.exec(linkBlock)) !== null) {
      const body = match[1];
      const meshMatch = /<mesh\b([^>]*)\/?\s*>/i.exec(body);
      if (!meshMatch) continue;
      const filename = readAttr(meshMatch[1], 'filename');
      if (!filename) {
        notes.push({
          kind: 'missing_attribute',
          element: `${linkName}.${kind}.mesh`,
          message: `Mesh element in "${linkName}" (${kind}) is missing a filename attribute.`,
        });
        continue;
      }
      refs.push({
        kind,
        filename,
        scale: parseVec3(readAttr(meshMatch[1], 'scale'), ONE_VEC),
        origin: parseOrigin(body),
      });
      notes.push({
        kind: 'mesh_reference',
        element: `${linkName}.${kind}.mesh`,
        message: `Preserved ${kind} mesh reference "${filename}" (not converted to B-Rep solid).`,
      });
    }
  }
  return refs;
}

export function importUrdfRobot(xml: string): ImportedRobotModel {
  const notes: RobotImportNote[] = [];
  const robotMatch = /<robot\b([^>]*)>/i.exec(xml);
  const robotName = (robotMatch ? readAttr(robotMatch[1], 'name') : undefined) || 'robot';

  for (const tag of ['transmission', 'gazebo', 'material']) {
    const re = new RegExp(`<${tag}\\b`, 'gi');
    let count = 0;
    while (re.exec(xml) !== null) count++;
    if (count > 0) {
      notes.push({
        kind: 'unsupported_element',
        element: tag,
        message: `Found ${count} <${tag}> element(s); retained in report note rather than silently dropped.`,
      });
    }
  }

  const links: ImportedRobotLink[] = [];
  const linkRe = /<link\b([^>]*?)(?:\/>|>([\s\S]*?)<\/link>)/gi;
  let lm: RegExpExecArray | null;
  while ((lm = linkRe.exec(xml)) !== null) {
    const name = readAttr(lm[1], 'name');
    if (!name) continue;
    const body = lm[2] ?? '';
    const inertial = parseInertial(body);
    if (inertial) {
      if (!Number.isFinite(inertial.massKg) || inertial.massKg < 0) {
        throw new RangeError(`importUrdfRobot: link "${name}" has invalid negative or non-finite mass (${String(inertial.massKg)})`);
      }
      const { ixx, iyy, izz } = inertial.inertia;
      if (!Number.isFinite(ixx) || ixx < 0 || !Number.isFinite(iyy) || iyy < 0 || !Number.isFinite(izz) || izz < 0) {
        throw new RangeError(
          `importUrdfRobot: link "${name}" has negative or non-finite principal inertia (ixx=${String(ixx)}, iyy=${String(iyy)}, izz=${String(izz)})`,
        );
      }
    }
    const meshes = parseMeshRefs(body, name, notes);
    links.push({
      name,
      ...(inertial ? { inertial } : {}),
      meshes,
    });
  }

  const joints: ImportedRobotJoint[] = [];
  const childLinks = new Set<string>();
  const jointRe = /<joint\b([^>]*)>([\s\S]*?)<\/joint>/gi;
  let jm: RegExpExecArray | null;
  while ((jm = jointRe.exec(xml)) !== null) {
    const name = readAttr(jm[1], 'name');
    const rawType = (readAttr(jm[1], 'type') ?? 'fixed').toLowerCase();
    if (!name) continue;
    let type: ImportedRobotJointType = 'fixed';
    if (SUPPORTED_JOINT_TYPES.has(rawType)) {
      type = rawType as ImportedRobotJointType;
    } else {
      notes.push({
        kind: 'unknown_joint_type',
        element: `joint:${name}`,
        message: `Unsupported joint type "${rawType}" mapped to "fixed".`,
      });
    }
    const body = jm[2];
    const parentMatch = /<parent\b([^>]*)\/?\s*>/i.exec(body);
    const childMatch = /<child\b([^>]*)\/?\s*>/i.exec(body);
    const parent = parentMatch ? (readAttr(parentMatch[1], 'link') ?? '') : '';
    const child = childMatch ? (readAttr(childMatch[1], 'link') ?? '') : '';
    if (child) childLinks.add(child);
    const axisMatch = /<axis\b([^>]*)\/?\s*>/i.exec(body);
    const axis = axisMatch ? parseVec3(readAttr(axisMatch[1], 'xyz'), DEFAULT_AXIS) : DEFAULT_AXIS;
    if (type !== 'fixed') {
      const axisNorm = Math.hypot(axis.x, axis.y, axis.z);
      if (!Number.isFinite(axisNorm) || axisNorm <= 1e-12) {
        throw new RangeError(
          `importUrdfRobot: joint "${name}" (${type}) axis must be a finite non-zero vector (got ${axis.x} ${axis.y} ${axis.z})`,
        );
      }
    }
    const limitMatch = /<limit\b([^>]*)\/?\s*>/i.exec(body);
    const limit: ImportedRobotJointLimit | undefined = limitMatch
      ? {
          ...(parseNum(readAttr(limitMatch[1], 'lower')) !== undefined ? { lower: parseNum(readAttr(limitMatch[1], 'lower')) } : {}),
          ...(parseNum(readAttr(limitMatch[1], 'upper')) !== undefined ? { upper: parseNum(readAttr(limitMatch[1], 'upper')) } : {}),
          ...(parseNum(readAttr(limitMatch[1], 'effort')) !== undefined ? { effort: parseNum(readAttr(limitMatch[1], 'effort')) } : {}),
          ...(parseNum(readAttr(limitMatch[1], 'velocity')) !== undefined ? { velocity: parseNum(readAttr(limitMatch[1], 'velocity')) } : {}),
        }
      : undefined;
    const mimicMatch = /<mimic\b([^>]*)\/?\s*>/i.exec(body);
    const mimicJoint = mimicMatch ? readAttr(mimicMatch[1], 'joint') : undefined;
    const mimic: ImportedRobotJointMimic | undefined = mimicMatch && mimicJoint
      ? {
          joint: mimicJoint,
          multiplier: parseNum(readAttr(mimicMatch[1], 'multiplier')) ?? 1,
          offset: parseNum(readAttr(mimicMatch[1], 'offset')) ?? 0,
        }
      : undefined;

    joints.push({
      name,
      type,
      parent,
      child,
      origin: parseOrigin(body),
      axis,
      ...(limit ? { limit } : {}),
      ...(mimic ? { mimic } : {}),
    });
  }

  const linkNames = new Set(links.map((l) => l.name));
  const adjacency = new Map<string, string[]>();
  for (const joint of joints) {
    if (!joint.parent || !linkNames.has(joint.parent)) {
      throw new RangeError(
        `importUrdfRobot: joint "${joint.name}" references missing parent link "${joint.parent}"`,
      );
    }
    if (!joint.child || !linkNames.has(joint.child)) {
      throw new RangeError(
        `importUrdfRobot: joint "${joint.name}" references missing child link "${joint.child}"`,
      );
    }
    if (joint.parent === joint.child) {
      throw new RangeError(
        `importUrdfRobot: kinematic cycle detected at joint "${joint.name}" (link "${joint.parent}" references itself)`,
      );
    }
    const list = adjacency.get(joint.parent);
    if (list) list.push(joint.child);
    else adjacency.set(joint.parent, [joint.child]);
  }

  // Full 3-color DFS cycle detection across all links (0 = unvisited, 1 = visiting, 2 = done).
  const visitState = new Map<string, number>();
  const dfsCheckCycle = (node: string): void => {
    visitState.set(node, 1);
    for (const next of adjacency.get(node) ?? []) {
      const st = visitState.get(next) ?? 0;
      if (st === 1) {
        throw new RangeError(
          `importUrdfRobot: kinematic cycle detected involving link "${node}" -> "${next}"`,
        );
      }
      if (st === 0) dfsCheckCycle(next);
    }
    visitState.set(node, 2);
  };
  for (const link of links) {
    if ((visitState.get(link.name) ?? 0) === 0) {
      dfsCheckCycle(link.name);
    }
  }

  const rootLink = links.find((l) => !childLinks.has(l.name))?.name ?? null;

  return {
    format: 'urdf',
    name: robotName,
    meshMode: 'reference',
    rootLink,
    links,
    joints,
    notes,
  };
}

function fmtVec(v: ImportedRobotVec3): string {
  return `${v.x} ${v.y} ${v.z}`;
}

export function exportUrdfRobot(model: ImportedRobotModel): string {
  const lines: string[] = [`<?xml version="1.0"?>`, `<robot name="${escapeXmlAttr(model.name)}">`];
  for (const link of model.links) {
    lines.push(`  <link name="${escapeXmlAttr(link.name)}">`);
    if (link.inertial) {
      const i = link.inertial;
      lines.push(`    <inertial>`);
      lines.push(`      <origin xyz="${fmtVec(i.origin.xyz)}" rpy="${fmtVec(i.origin.rpy)}"/>`);
      lines.push(`      <mass value="${i.massKg}"/>`);
      lines.push(
        `      <inertia ixx="${i.inertia.ixx}" ixy="${i.inertia.ixy}" ixz="${i.inertia.ixz}" iyy="${i.inertia.iyy}" iyz="${i.inertia.iyz}" izz="${i.inertia.izz}"/>`,
      );
      lines.push(`    </inertial>`);
    }
    for (const mesh of link.meshes) {
      lines.push(`    <${mesh.kind}>`);
      lines.push(`      <origin xyz="${fmtVec(mesh.origin.xyz)}" rpy="${fmtVec(mesh.origin.rpy)}"/>`);
      lines.push(`      <geometry><mesh filename="${escapeXmlAttr(mesh.filename)}" scale="${fmtVec(mesh.scale)}"/></geometry>`);
      lines.push(`    </${mesh.kind}>`);
    }
    lines.push(`  </link>`);
  }
  for (const joint of model.joints) {
    lines.push(`  <joint name="${escapeXmlAttr(joint.name)}" type="${escapeXmlAttr(joint.type)}">`);
    lines.push(`    <parent link="${escapeXmlAttr(joint.parent)}"/>`);
    lines.push(`    <child link="${escapeXmlAttr(joint.child)}"/>`);
    lines.push(`    <origin xyz="${fmtVec(joint.origin.xyz)}" rpy="${fmtVec(joint.origin.rpy)}"/>`);
    lines.push(`    <axis xyz="${fmtVec(joint.axis)}"/>`);
    if (joint.limit) {
      const attrs = [
        joint.limit.lower !== undefined ? `lower="${joint.limit.lower}"` : '',
        joint.limit.upper !== undefined ? `upper="${joint.limit.upper}"` : '',
        joint.limit.effort !== undefined ? `effort="${joint.limit.effort}"` : '',
        joint.limit.velocity !== undefined ? `velocity="${joint.limit.velocity}"` : '',
      ].filter(Boolean).join(' ');
      if (attrs) lines.push(`    <limit ${attrs}/>`);
    }
    if (joint.mimic) {
      lines.push(
        `    <mimic joint="${escapeXmlAttr(joint.mimic.joint)}" multiplier="${joint.mimic.multiplier}" offset="${joint.mimic.offset}"/>`,
      );
    }
    lines.push(`  </joint>`);
  }
  lines.push(`</robot>`);
  return lines.join('\n') + '\n';
}

export function verifyUrdfRoundTrip(xml: string, tolerance = 1e-6): UrdfRoundTripReport {
  const first = importUrdfRobot(xml);
  const reExported = exportUrdfRobot(first);
  const second = importUrdfRobot(reExported);
  const mismatches: string[] = [];
  let maxError = 0;

  const track = (label: string, a: number | undefined, b: number | undefined) => {
    if (a === undefined && b === undefined) return;
    if (a === undefined || b === undefined) {
      mismatches.push(`${label}: ${String(a)} !== ${String(b)}`);
      return;
    }
    const err = Math.abs(a - b);
    if (err > maxError) maxError = err;
    if (err > tolerance) mismatches.push(`${label}: diff ${err} > ${tolerance}`);
  };

  const linkCountMatch = first.links.length === second.links.length;
  const jointCountMatch = first.joints.length === second.joints.length;
  if (!linkCountMatch) mismatches.push(`link count: ${first.links.length} !== ${second.links.length}`);
  if (!jointCountMatch) mismatches.push(`joint count: ${first.joints.length} !== ${second.joints.length}`);

  for (let i = 0; i < Math.min(first.links.length, second.links.length); i++) {
    const a = first.links[i];
    const b = second.links[i];
    if (a.name !== b.name) mismatches.push(`link[${i}].name: ${a.name} !== ${b.name}`);
    track(`link[${i}].massKg`, a.inertial?.massKg, b.inertial?.massKg);
    track(`link[${i}].ixx`, a.inertial?.inertia.ixx, b.inertial?.inertia.ixx);
  }
  for (let i = 0; i < Math.min(first.joints.length, second.joints.length); i++) {
    const a = first.joints[i];
    const b = second.joints[i];
    if (a.name !== b.name || a.type !== b.type || a.parent !== b.parent || a.child !== b.child) {
      mismatches.push(`joint[${i}] topology mismatch`);
    }
    track(`joint[${i}].lower`, a.limit?.lower, b.limit?.lower);
    track(`joint[${i}].upper`, a.limit?.upper, b.limit?.upper);
    track(`joint[${i}].mimic.multiplier`, a.mimic?.multiplier, b.mimic?.multiplier);
  }

  return {
    ok: mismatches.length === 0,
    maxError,
    linkCountMatch,
    jointCountMatch,
    mismatches,
  };
}
