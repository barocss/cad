import { mulMat3 as mul, applyMat3 as ap } from './mat3-internal.js';
// MJCF export (RM5, O18): the same robot as the URDF (robotParts: link frames at the joints, RM3 inertials, meshes and
// convex hulls in metres) as a MuJoCo model. Bodies nest as the tree does, each at its link frame in its parent's
// (pos, and quat as w x y z); a moving joint is a hinge or a slide at the body's origin along its axis (Z), with a
// range when it has limits; a fixed one is no joint (the body welded to its parent); the base link is a body in the
// world without a joint (fixed). Each link has a visual geom (no contacts, group 1) and a collision geom on its hull
// (group 3); its explicit <inertial> wins over the geoms'. A gear follower is an equality: joint1 = multiplier ×
// joint2 (polycoef "0 m 0 0 0"). Gravity −9.81 m/s² on Z; no damping, friction or actuators are invented — a passive
// model as the parts and their mates make it. A loop closed (RM8, O45: its pin found and planar) is an equality
// <connect body1 body2 anchor> at the pin, the anchor in body1's frame; a loop not closed is left out, noted.
import { mimicInSI, type JointTree } from './joints';
import type { Mat3, V3 } from './inertia';
import { encodeBinaryStl } from '@barocss/cad';
import { esc, frameExportNames, namer, num, nums, robotParts, type UrdfFile, type UrdfPart, type UrdfRefusal } from './urdf';
import {
  validateMultiConvexOptions,
  validateRobotCollisionMode,
  type MultiConvexOptions,
  type RobotCollisionMode,
} from './collisionProxy';
import { buildContinuumMjcfFragments } from './continuum';
import { matTranspose as tr } from '../engine/vec3';

export const MJCF_EXPORT_VERSION = 'barocss-mjcf-v1';
export type MjcfResult =
  | { ok: true; xml: string; files: UrdfFile[]; names: { links: Record<string, string>; joints: Record<string, string> }; notes: string[]; frames: Map<string, { R: Mat3; o: V3 }> }
  | { ok: false; refusals: { code: UrdfRefusal; message: string }[] };
/** A rotation's unit quaternion, w x y z (w ≥ 0), by the largest of its four (Shepperd). */
export function quatOf(R: Mat3): [number, number, number, number] {
  const t = R[0] + R[4] + R[8];
  let q: [number, number, number, number];
  if (t > 0) { const s = Math.sqrt(t + 1) * 2; q = [s / 4, (R[7] - R[5]) / s, (R[2] - R[6]) / s, (R[3] - R[1]) / s]; }
  else if (R[0] > R[4] && R[0] > R[8]) { const s = Math.sqrt(1 + R[0] - R[4] - R[8]) * 2; q = [(R[7] - R[5]) / s, s / 4, (R[1] + R[3]) / s, (R[2] + R[6]) / s]; }
  else if (R[4] > R[8]) { const s = Math.sqrt(1 + R[4] - R[0] - R[8]) * 2; q = [(R[2] - R[6]) / s, (R[1] + R[3]) / s, s / 4, (R[5] + R[7]) / s]; }
  else { const s = Math.sqrt(1 + R[8] - R[0] - R[4]) * 2; q = [(R[3] - R[1]) / s, (R[2] + R[6]) / s, (R[5] + R[7]) / s, s / 4]; }
  const l = Math.hypot(...q), sign = q[0] < 0 ? -1 : 1;
  return q.map(x => (sign * x) / l) as [number, number, number, number];
}

/** The robot as an MJCF model and its mesh files, or what refuses it (the same refusals as URDF). */
/** A loop's closure as MJCF writes it: its two links and the pin they share (world, mm, at the solved pose). */
export interface MjcfClosure { a: string; b: string; point: readonly number[] }
export type MjcfActuatorKind = 'motor' | 'position' | 'velocity';
export interface MjcfJointExportControl {
  readonly damping?: number;
  readonly armature?: number;
  readonly frictionloss?: number;
  readonly actuatorKind?: MjcfActuatorKind;
  readonly kp?: number;
  readonly kv?: number;
  readonly gear?: number;
  readonly ctrlRange?: readonly [number, number];
}
export interface MjcfExportOptions {
  readonly jointControls?: Readonly<Record<string, MjcfJointExportControl>>;
  readonly defaultDamping?: number;
  readonly defaultArmature?: number;
  readonly defaultFrictionloss?: number;
  readonly defaultActuatorKind?: MjcfActuatorKind;
  readonly collisionMode?: RobotCollisionMode;
  readonly multiConvex?: MultiConvexOptions;
}
const VALID_MJCF_ACTUATOR_KINDS = new Set<string>(['motor', 'position', 'velocity']);

function validateMjcfExportOptions(options?: MjcfExportOptions): { code: UrdfRefusal; message: string }[] {
  if (!options) return [];
  const refusals: { code: UrdfRefusal; message: string }[] = [];
  const checkNonNeg = (label: string, v: number | undefined) => {
    if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || v < 0)) {
      refusals.push({ code: 'CONTROL_OPTION_INVALID', message: `[CONTROL_OPTION_INVALID] ${label} must be a non-negative finite number (got ${String(v)})` });
    }
  };
  const checkNonZero = (label: string, v: number | undefined) => {
    if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || v === 0)) {
      refusals.push({ code: 'CONTROL_OPTION_INVALID', message: `[CONTROL_OPTION_INVALID] ${label} must be a non-zero finite number (got ${String(v)})` });
    }
  };
  const checkKind = (label: string, k: string | undefined) => {
    if (k !== undefined && !VALID_MJCF_ACTUATOR_KINDS.has(k)) {
      refusals.push({ code: 'CONTROL_OPTION_INVALID', message: `[CONTROL_OPTION_INVALID] ${label} must be 'motor', 'position', or 'velocity' (got ${String(k)})` });
    }
  };
  checkNonNeg('defaultDamping', options.defaultDamping);
  checkNonNeg('defaultArmature', options.defaultArmature);
  checkNonNeg('defaultFrictionloss', options.defaultFrictionloss);
  checkKind('defaultActuatorKind', options.defaultActuatorKind);
  const modeErr = validateRobotCollisionMode(options.collisionMode, 'collisionMode');
  if (modeErr) refusals.push({ code: 'COLLISION_OVERRIDE_INVALID', message: modeErr });
  const mcErr = validateMultiConvexOptions(options.multiConvex);
  if (mcErr) refusals.push({ code: 'COLLISION_OVERRIDE_INVALID', message: mcErr });
  if (options.jointControls) {
    for (const [key, ctrl] of Object.entries(options.jointControls)) {
      if (!ctrl) continue;
      checkNonNeg(`jointControls[${key}].damping`, ctrl.damping);
      checkNonNeg(`jointControls[${key}].armature`, ctrl.armature);
      checkNonNeg(`jointControls[${key}].frictionloss`, ctrl.frictionloss);
      checkNonNeg(`jointControls[${key}].kp`, ctrl.kp);
      checkNonNeg(`jointControls[${key}].kv`, ctrl.kv);
      checkNonZero(`jointControls[${key}].gear`, ctrl.gear);
      checkKind(`jointControls[${key}].actuatorKind`, ctrl.actuatorKind);
      if (ctrl.ctrlRange !== undefined) {
        if (
          !Array.isArray(ctrl.ctrlRange) || ctrl.ctrlRange.length !== 2
          || typeof ctrl.ctrlRange[0] !== 'number' || typeof ctrl.ctrlRange[1] !== 'number'
          || !Number.isFinite(ctrl.ctrlRange[0]) || !Number.isFinite(ctrl.ctrlRange[1])
          || ctrl.ctrlRange[0] > ctrl.ctrlRange[1]
        ) {
          refusals.push({ code: 'CONTROL_OPTION_INVALID', message: `[CONTROL_OPTION_INVALID] jointControls[${key}].ctrlRange must be a finite [min, max] pair with min <= max` });
        }
      }
    }
  }
  return refusals;
}

export function exportMjcf(
  tree: JointTree,
  partOf: (part: string) => UrdfPart | null,
  modelName: string,
  closures: readonly MjcfClosure[] = [],
  options?: MjcfExportOptions,
): MjcfResult {
  const optRefusals = validateMjcfExportOptions(options);
  if (optRefusals.length) return { ok: false, refusals: optRefusals };
  const parts = robotParts(tree, partOf, options ? { collisionMode: options.collisionMode, multiConvex: options.multiConvex } : undefined);
  if ('refusals' in parts) return { ok: false, refusals: parts.refusals };
  const { world, inertias, meshes, notes } = parts;
  const linkName = namer(), jointName = namer(), names = { links: {} as Record<string, string>, joints: {} as Record<string, string> };
  for (const l of tree.links) names.links[l.id] = linkName(l.id);
  for (const j of tree.joints) names.joints[j.key] = jointName(j.key);
  const frameNames = frameExportNames(parts.frames, linkName, jointName);
  if (!(frameNames instanceof Map)) return { ok: false, refusals: [frameNames] };
  const files: UrdfFile[] = [], assets: string[] = [];
  for (const l of tree.links) {
    const m = meshes.get(l.id); if (!m) continue;
    const n = names.links[l.id];
    files.push({ path: `meshes/${n}.stl`, data: encodeBinaryStl(m.visual.positions, m.visual.indices, `barocss ${n} visual (m)`) });
    assets.push(`    <mesh name="${n}" file="${n}.stl"/>`);
    if (m.collision.kind === 'mesh') {
      const label = m.collision.mode === 'convex_hull' ? 'convex hull' : m.collision.mode;
      files.push({ path: `meshes/${n}_collision.stl`, data: encodeBinaryStl(m.collision.positions, m.collision.indices, `barocss ${n} ${label} (m)`) });
      assets.push(`    <mesh name="${n}_collision" file="${n}_collision.stl"/>`);
    } else if (m.collision.kind === 'multi_convex') {
      for (let hi = 0; hi < m.collision.hulls.length; hi++) {
        const hull = m.collision.hulls[hi];
        files.push({ path: `meshes/${n}_collision_${hi}.stl`, data: encodeBinaryStl(hull.positions, hull.indices, `barocss ${n} multi_convex ${hi} (m)`) });
        assets.push(`    <mesh name="${n}_collision_${hi}" file="${n}_collision_${hi}.stl"/>`);
      }
    }
  }
  const children = new Map<string, typeof tree.joints>();
  for (const j of tree.joints) (children.get(j.parent) ?? children.set(j.parent, []).get(j.parent)!).push(j);
  const body: string[] = [];
  let hasDynamics = false;
  const write = (link: string, depth: number, pos: V3, R: Mat3, joint?: (typeof tree.joints)[number]) => {
    const pad = '  '.repeat(depth), n = names.links[link], li = inertias.get(link), m = meshes.get(link);
    body.push(`${pad}<body name="${n}" pos="${nums(pos)}" quat="${nums(quatOf(R))}">`);
    if (li) { const I = li.inertia; body.push(`${pad}  <inertial pos="${nums(li.comM)}" mass="${num(li.massKg)}" fullinertia="${nums([I[0], I[4], I[8], I[1], I[2], I[5]])}"/>`); }
    else body.push(`${pad}  <inertial pos="0 0 0" mass="1e-9" diaginertia="1e-15 1e-15 1e-15"/>`);
    if (joint && joint.type !== 'fixed') {
      const jn = names.joints[joint.key];
      const ctrl = options?.jointControls?.[joint.key] ?? options?.jointControls?.[jn];
      const damping = ctrl?.damping ?? options?.defaultDamping;
      const armature = ctrl?.armature ?? options?.defaultArmature;
      const frictionloss = ctrl?.frictionloss ?? options?.defaultFrictionloss;
      const axis = ap(tr(world.get(link)!.R), joint.axis).map(v => (Math.abs(v) < 1e-12 ? 0 : v)), l = joint.limit, k = joint.type === 'prismatic' ? 1e-3 : 1;
      const range = l?.lower !== undefined && l.upper !== undefined && joint.type !== 'continuous' ? ` range="${num(l.lower * k)} ${num(l.upper * k)}"` : '';
      if (damping !== undefined || armature !== undefined || frictionloss !== undefined) hasDynamics = true;
      const dampAttr = damping !== undefined ? ` damping="${num(damping)}"` : '';
      const armAttr = armature !== undefined ? ` armature="${num(armature)}"` : '';
      const fricAttr = frictionloss !== undefined ? ` frictionloss="${num(frictionloss)}"` : '';
      body.push(`${pad}  <joint name="${jn}" type="${joint.type === 'prismatic' ? 'slide' : 'hinge'}" pos="0 0 0" axis="${nums(axis)}"${range}${dampAttr}${armAttr}${fricAttr}/>`);
    }
    if (m) {
      body.push(`${pad}  <geom name="${n}_visual" type="mesh" mesh="${n}" contype="0" conaffinity="0" group="1"/>`);
      const col = m.collision;
      if (col.kind === 'mesh') {
        body.push(`${pad}  <geom name="${n}_collision" type="mesh" mesh="${n}_collision" group="3"/>`);
      } else if (col.kind === 'multi_convex') {
        for (let hi = 0; hi < col.hulls.length; hi++) {
          body.push(`${pad}  <geom name="${n}_collision_${hi}" type="mesh" mesh="${n}_collision_${hi}" group="3"/>`);
        }
      } else if (col.kind === 'box') {
        body.push(`${pad}  <geom name="${n}_collision" type="box" pos="${nums(col.centerM)}" size="${nums([col.sizeM[0] * 0.5, col.sizeM[1] * 0.5, col.sizeM[2] * 0.5])}" group="3"/>`);
      } else if (col.kind === 'cylinder') {
        body.push(`${pad}  <geom name="${n}_collision" type="cylinder" pos="${nums(col.centerM)}" quat="${nums(col.quatWxyz)}" size="${num(col.radiusM)} ${num(col.lengthM * 0.5)}" group="3"/>`);
      } else if (col.kind === 'sphere') {
        body.push(`${pad}  <geom name="${n}_collision" type="sphere" pos="${nums(col.centerM)}" size="${num(col.radiusM)}" group="3"/>`);
      }
      // col.kind === 'disabled' -> visual & inertial kept, collision geom omitted (#3877)
    }
    // (O12: a frame a body welded to its link — no joint, no mass — with a site of its name at its origin.)
    for (const f of parts.frames) if (f.link === link) {
      const fn = frameNames.get(f.name)!.link;
      body.push(`${pad}  <body name="${fn}" pos="${nums(f.t.map(v => v / 1000))}" quat="${nums(quatOf(f.R))}">`, `${pad}    <site name="${fn}" pos="0 0 0"/>`, `${pad}  </body>`);
    }
    for (const j of children.get(link) ?? []) {
      const P = world.get(link)!, C = world.get(j.child)!;
      write(j.child, depth + 1, ap(tr(P.R), [C.o[0] - P.o[0], C.o[1] - P.o[1], C.o[2] - P.o[2]]).map(v => v / 1000) as V3, mul(tr(P.R), C.R), j);
    }
    body.push(`${pad}</body>`);
  };
  const root = world.get(tree.base)!;
  write(tree.base, 2, root.o.map(v => v / 1000) as V3, root.R);
  const equality = tree.joints.filter(j => j.mimic).map(j => {
    const mm = mimicInSI(j, tree)!;
    return `    <joint joint1="${names.joints[j.key]}" joint2="${names.joints[j.mimic!.joint]}" polycoef="${num(mm.offset)} ${num(mm.multiplier)} 0 0 0"/>`;
  });
  // (The pin in body1's link frame, m: MuJoCo takes body2's point from where it stands at qpos 0, the solved pose.)
  for (const c of closures) { const F = world.get(c.a)!, anchor = ap(tr(F.R), [c.point[0] - F.o[0], c.point[1] - F.o[1], c.point[2] - F.o[2]]).map(v => v / 1000); equality.push(`    <connect name="loop_${names.links[c.a]}_${names.links[c.b]}" body1="${names.links[c.a]}" body2="${names.links[c.b]}" anchor="${nums(anchor)}"/>`); }
  const actuators: string[] = [];
  for (const j of tree.joints) {
    if (j.type === 'fixed' || j.mimic) continue;
    const jn = names.joints[j.key];
    const ctrl = options?.jointControls?.[j.key] ?? options?.jointControls?.[jn];
    const actKind = ctrl?.actuatorKind ?? options?.defaultActuatorKind;
    if (!actKind) continue;
    const k = j.type === 'prismatic' ? 1e-3 : 1;
    const gear = ctrl?.gear ?? 1;
    const gearAttr = ctrl?.gear !== undefined ? ` gear="${num(ctrl.gear)}"` : '';
    let range: readonly [number, number] | undefined = ctrl?.ctrlRange;
    if (!range && j.limit) {
      if (actKind === 'motor' && j.limit.effort !== undefined && j.limit.effort > 0) {
        const maxCtrl = j.limit.effort / Math.abs(gear);
        range = [-maxCtrl, maxCtrl];
      } else if (actKind === 'position' && j.limit.lower !== undefined && j.limit.upper !== undefined) {
        const lo = j.limit.lower * k * gear;
        const hi = j.limit.upper * k * gear;
        range = [Math.min(lo, hi), Math.max(lo, hi)];
      } else if (actKind === 'velocity' && j.limit.velocity !== undefined && j.limit.velocity > 0) {
        const maxCtrl = j.limit.velocity * k * Math.abs(gear);
        range = [-maxCtrl, maxCtrl];
      }
    }
    const ctrlAttr = range ? ` ctrllimited="true" ctrlrange="${num(range[0])} ${num(range[1])}"` : '';
    if (actKind === 'position') {
      const kpAttr = ctrl?.kp !== undefined ? ` kp="${num(ctrl.kp)}"` : '';
      actuators.push(`    <position name="${jn}_act" joint="${jn}"${kpAttr}${gearAttr}${ctrlAttr}/>`);
    } else if (actKind === 'velocity') {
      const kvAttr = ctrl?.kv !== undefined ? ` kv="${num(ctrl.kv)}"` : '';
      actuators.push(`    <velocity name="${jn}_act" joint="${jn}"${kvAttr}${gearAttr}${ctrlAttr}/>`);
    } else {
      actuators.push(`    <motor name="${jn}_act" joint="${jn}"${gearAttr}${ctrlAttr}/>`);
    }
  }
  const tendons: string[] = [];
  if (tree.continuum) {
    const frag = buildContinuumMjcfFragments(tree.continuum);
    if ('ok' in frag) {
      notes.push(`Continuum mechanism omitted from MJCF: ${frag.message}`);
    } else {
      body.push(...frag.bodyXml);
      tendons.push(...frag.tendonXml);
      actuators.push(...frag.actuatorXml);
      notes.push(...frag.notes);
    }
  }
  const controlNote = hasDynamics || actuators.length > 0
    ? 'explicit joint dynamics/actuators exported from options'
    : 'a passive model (no damping, friction or actuators)';
  const xml = ['<?xml version="1.0"?>', `<!-- ${MJCF_EXPORT_VERSION}: barocss CAD Studio. SI units; each body at its link frame (at its joint, Z on the axis); joint values 0 at the pose the mates solve to; ${controlNote}. -->`,
    `<mujoco model="${esc(modelName.replace(/[^A-Za-z0-9_-]/g, '_') || 'robot')}">`, '  <compiler angle="radian" meshdir="meshes" autolimits="true"/>', '  <option gravity="0 0 -9.81"/>',
    ...(assets.length ? ['  <asset>', ...assets, '  </asset>'] : []), '  <worldbody>', ...body, '  </worldbody>', ...(tendons.length ? ['  <tendon>', ...tendons, '  </tendon>'] : []), ...(equality.length ? ['  <equality>', ...equality, '  </equality>'] : []), ...(actuators.length ? ['  <actuator>', ...actuators, '  </actuator>'] : []), '</mujoco>', ''].join('\n');
  return { ok: true, xml, files, names, notes, frames: world };
}
