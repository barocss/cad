// Flexible sub-assemblies (roadmap 10 ④, RS7.4): a sub-assembly placed as an occurrence keeps its own joint state. The
// sub-assembly's mates make a joint tree (robot/joints.ts, keys `base~lid`, `lid~pin`); `PartInstance.joints` holds this
// occurrence's values for them, in the tree's units (radians, mm), as OFFSETS from the pose the sub-assembly was saved in
// (the pose its mates solve to, where every joint reads 0): `{}` is the rigid fold, unset keys are 0. The posed
// sub-assembly is the same document with each nested part's placement moved by its link's motion (robot/fk.ts), so the
// fold, the face tables, the occurrence paths (names do not change with pose), the exports and the mates to a nested
// path (`sub1/lid`) all read the one posed document (`bodyDocOf`). A sub-assembly whose tree cannot pose it — its
// mates unmet, a part joined to nothing, a loop — or a key the tree lacks folds rigid, and the problem is reported by
// `instanceJointsOf`, never dropped. v1: the joints of the immediate sub-assembly only; a deeper sub-assembly's own
// occurrences keep their own `joints`. Cam couplings inside are read (a follower takes its leader's value); gear pairs are not built here, so a gear's follower holds its pose.
import type { InstanceRigidity, PartInstance, StudioDoc } from '../doc/types';
import { refusal } from '../engine/refusal';
import { clean, eulerOf, placementOf, axisAngle, matMul, type Mat3 } from '../engine/placement';
import { hostOf } from '../doc/occurrencePath';
import { add, cross, dot, len, sub, type Vec3 } from '../engine/vec3';
import { BASE, mateCurveSegments, mateFacesOf, planesAligned, type Mate, type FaceTable, type MateFace } from './matesCore';
import { evaluatePathAtArcLength, projectPointOntoSegments, segmentsLength, transformCurveSegment, type CurveSegment, type PathSample } from './pathCurve';
import { jointTreeOf, type Joint, type JointTree } from '../robot/joints';
import { forwardKinematics, invert, type Motion } from '../robot/fk';
import { closeLoopsWithFk, loopCloserFromSolved, type LoopCloser } from '../robot/loopClosureCore';
import { jointValuesIn, jointValuesOut } from '../robot/units';
import { drivenRefusal } from './patternExpand';
import { valuesProblem } from '../engine/jointValues';
import { instanceRigidity, isExplicitlyRigidInstance, isFlexibleInstance, linkOfPart, savedInstanceOf } from '../engine/instanceRigidity';
export { instanceRigidity, isExplicitlyRigidInstance, isFlexibleInstance, linkOfPart, savedInstanceOf };

import type { Edited, SolveProblem } from './editCore';

export interface InstanceJoint { key: string; type: 'revolute' | 'continuous' | 'prismatic'; parent: string; child: string; value: number; lower?: number; upper?: number }
export interface InstanceJoints { part: string; rigidity: InstanceRigidity; flexible: boolean; joints: InstanceJoint[]; problem?: string }
export interface SetInstanceRigidityOptions { part: string; rigidity?: InstanceRigidity; flexible?: boolean }
export interface SetInstanceJointsOptions { part: string; joints: Readonly<Record<string, number | null>>; replace?: boolean; rigidity?: InstanceRigidity; flexible?: boolean }
export interface FlexibleTermInput {
  mate: Mate;
  fixed: MateFace;
  moving: MateFace;
  label: string;
}

export interface FlexibleSolveOutput {
  R: Mat3;
  t: Vec3;
  joints: Record<string, number> | undefined;
  problems: { mate: string; reason: string }[];
}


export interface FlexibleCoreDeps {
  solveDoc: (doc: StudioDoc, before?: readonly PartInstance[], affectedMateIds?: ReadonlySet<string>) => { doc: StudioDoc; problems: SolveProblem[] };
  tablesFor: (doc: StudioDoc) => (part: string) => FaceTable | undefined;
}

export interface Posed { doc: StudioDoc; problem?: string }

export function createFlexibleCore({ solveDoc, tablesFor }: FlexibleCoreDeps) {
  const DEG = Math.PI / 180;
  
  /** A part's rigidity helpers live in engine/instanceRigidity.ts (re-exported above). */
  
  interface SubKinematics {
    readonly tree: JointTree;
    readonly closer: LoopCloser | null;
    readonly driverKeys: readonly string[];
    readonly passiveLoopKeys: ReadonlySet<string>;
  }
  
  const WHO = '\u0001who\u0001';
  const cachedKinematics = new WeakMap<StudioDoc, { kin: SubKinematics } | { problem: string }>();
  
  function stripRefusalCode(err: unknown): string {
    const raw = err instanceof Error ? err.message : String(err);
    return raw.replace(/^\[[A-Z0-9_]+\]\s*/, '');
  }
  
  function kinematicsOfSub(sub: StudioDoc, host: string): { kin: SubKinematics } | { problem: string } {
    if (!sub.instances?.length) return { problem: `${host} is not a sub-assembly: it holds no parts, so it has no joints` };
    if (!sub.mates?.length) return { problem: `${host} has no mates between its parts, so it has no joints` };
    let entry = cachedKinematics.get(sub);
    if (!entry) {
      const solved = solveDoc(sub);
      const tables = tablesFor(solved.doc);
      const tree = jointTreeOf(solved.doc, { instances: solved.doc.instances ?? [], problems: solved.problems }, tables);
      const bad = tree.problems[0];
      if (bad) {
        entry = { problem: `${WHO}: ${bad.message}` };
      } else if (tree.loops.length) {
        try {
          const closer = loopCloserFromSolved(
            { solvedDoc: solved.doc, tables, hostOf, mateFacesOf, forwardKinematics },
            tree,
          );
          const passiveLoopKeys = new Set<string>(closer ? closer.free.filter(k => !closer.drivers.includes(k)) : []);
          const driverKeys = tree.joints
            .filter(j => j.type !== 'fixed' && !j.mimic && !passiveLoopKeys.has(j.key))
            .map(j => j.key);
          if (!driverKeys.length) {
            entry = { problem: `${WHO}: its closed loop leaves 0 degrees of freedom` };
          } else {
            entry = { kin: { tree, closer, driverKeys, passiveLoopKeys } };
          }
        } catch (err) {
          entry = { problem: `${WHO}: ${stripRefusalCode(err)}` };
        }
      } else {
        const driverKeys = tree.joints.filter(j => j.type !== 'fixed' && !j.mimic).map(j => j.key);
        entry = { kin: { tree, closer: null, driverKeys, passiveLoopKeys: new Set() } };
      }
      cachedKinematics.set(sub, entry);
    }
    return 'problem' in entry ? { problem: entry.problem.split(WHO).join(host) } : entry;
  }
  
  function closeSubJoints(
    kin: SubKinematics,
    rawJoints: Readonly<Record<string, number>>,
    who: string,
    from?: Readonly<Record<string, number>>,
  ): { ok: true; values: Record<string, number> } | { ok: false; problem: string } {
    if (!kin.closer) return { ok: true, values: { ...rawJoints } };
    const loopDrivers: Record<string, number> = {};
    let anyNonZero = false;
    for (const k of kin.closer.drivers) {
      const v = rawJoints[k] ?? 0;
      loopDrivers[k] = v;
      if (Math.abs(v) > 1e-15) anyNonZero = true;
    }
    if (!anyNonZero && !from) {
      const zeroed: Record<string, number> = { ...rawJoints };
      for (const k of kin.closer.free) zeroed[k] ??= 0;
      return { ok: true, values: zeroed };
    }
    try {
      const closed = closeLoopsWithFk(forwardKinematics, kin.tree, kin.closer, loopDrivers, from);
      return { ok: true, values: { ...rawJoints, ...closed.q } };
    } catch (err) {
      if (from) {
        try {
          const fallback = closeLoopsWithFk(forwardKinematics, kin.tree, kin.closer, loopDrivers);
          return { ok: true, values: { ...rawJoints, ...fallback.q } };
        } catch (err2) {
          return { ok: false, problem: `${who}: ${stripRefusalCode(err2)}` };
        }
      }
      return { ok: false, problem: `${who}: ${stripRefusalCode(err)}` };
    }
  }
  
  /** The solved joint tree of a sub-assembly (cached per document object), or `null` when it cannot pose. */
  function subassemblyTreeOf(sub: StudioDoc): JointTree | null {
    if (!sub.instances?.length || !sub.mates?.length) return null;
    const k = kinematicsOfSub(sub, SUB_DUMMY);
    return 'kin' in k ? k.kin.tree : null;
  }
  const SUB_DUMMY = 'sub';
  
  /** A joint of a sub-assembly as the studio and the tools list it (degrees for a turn, mm for a slide). */
  /** A sub-assembly occurrence's joints, rigidity mode, or `problem` (plain words) when it has none that can be set. */
  
  /**
   * The joints of a sub-assembly occurrence with this occurrence's values and the limits (degrees / mm). A sub-assembly
   * whose tree cannot pose it lists none and says why; stale values (a key the tree no longer has, a value past a limit)
   * are the `problem`, the occurrence then folding rigid.
   */
  function instanceJointsOf(doc: StudioDoc, part: string): InstanceJoints {
    const inst = doc.instances?.find(i => i.id === part);
    if (!inst) throw refusal('NO_PART', `No part "${String(part)}"; parts: ${[BASE, ...(doc.instances ?? []).map(i => i.id)].join(', ')}.`);
    return jointsOfInstance(inst);
  }
  /** The same for an occurrence itself (the studio's panel reads it from the selected instance). */
  function jointsOfInstance(inst: PartInstance): InstanceJoints {
    const part = inst.id, rigidity = instanceRigidity(inst), flexible = rigidity === 'flexible';
    const kRes = kinematicsOfSub(inst.doc, `${inst.name} (${inst.id})`);
    if ('problem' in kRes) return { part, rigidity, flexible, joints: [], problem: kRes.problem };
    const { kin } = kRes;
    const activeJoints = isExplicitlyRigidInstance(inst) ? {} : (inst.joints ?? {});
    const own = jointValuesOut(kin.tree, activeJoints);
    const driverSet = new Set(kin.driverKeys);
    const joints = kin.tree.joints.filter(j => driverSet.has(j.key)).map((j): InstanceJoint => {
      const turn = j.type !== 'prismatic', k = turn ? DEG : 1, l = j.limit;
      return { key: j.key, type: j.type as InstanceJoint['type'], parent: j.parent, child: j.child, value: own[j.key] ?? 0, ...(l?.lower !== undefined ? { lower: clean(l.lower / k, 1e-9) } : {}), ...(l?.upper !== undefined ? { upper: clean(l.upper / k, 1e-9) } : {}) };
    });
    const why = isExplicitlyRigidInstance(inst) ? null : jointsProblem(inst, kin);
    return { part, rigidity, flexible, joints, ...(why ? { problem: why } : {}) };
  }
  
  /** Why an occurrence's stored values cannot pose its sub-assembly (plain words), or null. */
  function jointsProblem(inst: PartInstance, kin: SubKinematics, who = `${inst.name} (${inst.id})`): string | null {
    if (!inst.joints) return null;
    const bad = valuesProblem(inst.joints, who);
    if (bad) return bad;
    const { tree, driverKeys, passiveLoopKeys } = kin;
    const fk0 = forwardKinematics(tree, inst.joints);
    if (fk0.unknown.length) return `${who} has no joint "${fk0.unknown[0]}"; its joints: ${driverKeys.join(', ') || 'none'}`;
    const follower = Object.keys(inst.joints).find(k => tree.joints.find(j => j.key === k)?.mimic);
    if (follower) return `${who}: joint "${follower}" follows another joint and takes no value of its own`;
    const passive = Object.keys(inst.joints).find(k => passiveLoopKeys.has(k));
    if (passive) return `${who}: joint "${passive}" is a passive loop joint solved from ${kin.closer?.drivers.join(', ') || 'its driver'} and takes no value of its own`;
    const closed = closeSubJoints(kin, inst.joints, who);
    if (!closed.ok) return closed.problem;
    const fk = forwardKinematics(tree, closed.values);
    if (fk.outOfLimits.length) { const k = fk.outOfLimits[0], j = tree.joints.find(x => x.key === k)!, l = j.limit!, u = j.type === 'prismatic' ? 'mm' : 'degrees', s = j.type === 'prismatic' ? 1 : DEG; return `${who}: joint "${k}" is ${Number((fk.values[k] / s).toFixed(6))} ${u}, outside its limits ${l.lower !== undefined ? Number((l.lower / s).toFixed(6)) : 'no lower limit'} to ${l.upper !== undefined ? Number((l.upper / s).toFixed(6)) : 'no upper limit'}`; }
    return null;
  }
  
  /** A placement moved: x' = D (M x + T), as the instance's own position and rotation. */
  function moved(i: PartInstance, d: Motion): PartInstance {
    const { m, t } = placementOf(i), R = d.R;
    const M: Mat3 = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) M[r * 3 + c] = R[r * 3] * m[c] + R[r * 3 + 1] * m[3 + c] + R[r * 3 + 2] * m[6 + c];
    const position = [0, 1, 2].map(r => clean(R[r * 3] * t[0] + R[r * 3 + 1] * t[1] + R[r * 3 + 2] * t[2] + d.t[r])) as [number, number, number];
    return { ...i, position, rotation: eulerOf(M) as [number, number, number], savedPlacement: i.savedPlacement ?? { position: i.position, rotation: i.rotation } };
  }
  const still = (d: Motion) => d.t[0] === 0 && d.t[1] === 0 && d.t[2] === 0 && d.R[0] === 1 && d.R[1] === 0 && d.R[2] === 0 && d.R[3] === 0 && d.R[4] === 1 && d.R[5] === 0 && d.R[6] === 0 && d.R[7] === 0 && d.R[8] === 1;
  
  const posed = new WeakMap<StudioDoc, Map<string, Posed>>();
  
  /** The sub-assembly of an occurrence with its joint values applied, and the problem when they cannot be (then the document as saved). */
  function poseOf(inst: PartInstance): Posed {
    if (isExplicitlyRigidInstance(inst)) return { doc: inst.doc };
    const values = inst.joints, who = `${inst.name} (${inst.id})`;
    if (values === undefined) return { doc: inst.doc };
    const bad = valuesProblem(values, who);
    if (bad) return { doc: inst.doc, problem: bad };
    const keys = Object.keys(values).sort();
    if (!keys.length) return { doc: inst.doc };
    const key = keys.map(k => `${k}=${values[k]}`).join(';');
    let byValues = posed.get(inst.doc); if (!byValues) posed.set(inst.doc, byValues = new Map());
    let out = byValues.get(key);
    if (!out) { out = pose(inst); byValues.set(key, out); }
    return out.problem === undefined ? out : { doc: out.doc, problem: out.problem.split(WHO).join(who) };
  }
  
  function pose(inst: PartInstance): Posed {
    const kRes = kinematicsOfSub(inst.doc, WHO);
    if ('problem' in kRes) return { doc: inst.doc, problem: kRes.problem };
    const why = jointsProblem(inst, kRes.kin, WHO);
    if (why) return { doc: inst.doc, problem: why };
    if (Object.values(inst.joints!).every(v => v === 0)) return { doc: inst.doc };
    const closed = closeSubJoints(kRes.kin, inst.joints!, WHO);
    if (!closed.ok) return { doc: inst.doc, problem: closed.problem };
    const fk = forwardKinematics(kRes.kin.tree, closed.values);
    return { doc: { ...inst.doc, instances: inst.doc.instances!.map(n => { const d = fk.motions.get(n.id); return d && !still(d) ? moved(n, d) : n; }) } };
  }
  /** The document of an occurrence as it stands: its sub-assembly posed by its joint values (the very `inst.doc` when rigid or unposed). */
  const bodyDocOf = (inst: PartInstance): StudioDoc => !isExplicitlyRigidInstance(inst) && inst.joints ? poseOf(inst).doc : inst.doc;
  
  
  /**
   * Switch a sub-assembly occurrence between Rigid (single rigid body) and Flexible (internal child DOFs solve live inside
   * parent assembly mates and pose per occurrence), then re-solve the assembly.
   */
  function setInstanceRigidity(doc: StudioDoc, o: SetInstanceRigidityOptions): Edited {
    const instances = doc.instances ?? [], inst = instances.find(i => i.id === o.part);
    if (!inst) throw refusal('NO_PART', `No part "${String(o.part)}"; parts: ${instances.map(i => i.id).join(', ') || 'none (the base part is fixed at the origin)'}.`);
    const driven = drivenRefusal(doc, inst.id, 'set the seed\'s rigidity, or edit the pattern.');
    if (driven) throw driven;
    if (!inst.doc.instances?.length) throw refusal('VALUE', `${inst.name} (${inst.id}) is not a sub-assembly: only sub-assembly occurrences can switch between Rigid and Flexible.`);
    if (o.rigidity !== undefined && o.rigidity !== 'rigid' && o.rigidity !== 'flexible') {
      throw refusal('VALUE', `${inst.name} (${inst.id}): "rigidity" must be "rigid" or "flexible", not ${JSON.stringify(o.rigidity)}.`);
    }
    if (o.flexible !== undefined && typeof o.flexible !== 'boolean') {
      throw refusal('VALUE', `${inst.name} (${inst.id}): "flexible" must be a boolean, not ${JSON.stringify(o.flexible)}.`);
    }
    if (o.rigidity === undefined && o.flexible === undefined) {
      throw refusal('VALUE', `${inst.name} (${inst.id}): specify rigidity ("rigid" or "flexible") or flexible (true or false).`);
    }
    if (o.rigidity === 'rigid' && o.flexible === true || o.rigidity === 'flexible' && o.flexible === false) {
      throw refusal('VALUE', `${inst.name} (${inst.id}): rigidity (${o.rigidity}) contradicts flexible (${String(o.flexible)}).`);
    }
    const makeFlexible = o.rigidity !== undefined ? o.rigidity === 'flexible' : Boolean(o.flexible);
    const next: PartInstance = makeFlexible
      ? { ...inst, rigidity: 'flexible', flexible: true }
      : (() => { const copy: PartInstance = { ...inst, rigidity: 'rigid', flexible: false }; delete copy.joints; return copy; })();
    return solveDoc({ ...doc, instances: instances.map(i => i.id === inst.id ? next : i) }, instances);
  }
  
  
  /** set_part_joints: this occurrence's values for its sub-assembly's joints, each checked (unknown key, limits, a sub-assembly that cannot be posed), the assembly solved again as place_part's is. */
  function setInstanceJoints(doc: StudioDoc, o: SetInstanceJointsOptions): Edited {
    const instances = doc.instances ?? [], inst = instances.find(i => i.id === o.part);
    if (!inst) throw refusal('NO_PART', `No part "${String(o.part)}"; parts: ${instances.map(i => i.id).join(', ') || 'none (the base part is fixed at the origin)'}.`);
    const driven = drivenRefusal(doc, inst.id, 'set the seed\'s joints, or edit the pattern.');
    if (driven) throw driven;
    if (!o.joints || typeof o.joints !== 'object' || Array.isArray(o.joints)) throw refusal('VALUE', `${inst.name} (${inst.id}): "joints" is an object of joint key to value, e.g. {"base~lid": 45}.`);
    const who = `${inst.name} (${inst.id})`;
    if (o.replace && !Object.keys(o.joints).length) { const rigid: PartInstance = { ...inst }; delete rigid.joints; return solveDoc({ ...doc, instances: instances.map(i => i.id === inst.id ? rigid : i) }, instances); }
    if (isExplicitlyRigidInstance(inst)) throw refusal('VALUE', `${who} is set to Rigid; switch it to Flexible to articulate its joints.`);
    const kRes = kinematicsOfSub(inst.doc, who);
    if ('problem' in kRes) throw refusal('VALUE', `${kRes.problem}.`);
    const { kin } = kRes;
    const movable = kin.driverKeys;
    const given: Record<string, number> = {};
    for (const [k, v] of Object.entries(o.joints)) {
      const j = kin.tree.joints.find(x => x.key === k);
      if (!j) throw refusal('VALUE', `${who} has no joint "${k}"${k.includes('/') ? ' (only the joints of its own parts, not of a sub-assembly inside it)' : ''}; its joints: ${movable.join(', ') || 'none'}.`);
      if (j.type === 'fixed' || j.mimic) throw refusal('VALUE', `${who}: joint "${k}" ${j.mimic ? `follows ${j.mimic.joint}` : 'is fixed'} and takes no value.`);
      if (kin.passiveLoopKeys.has(k)) throw refusal('VALUE', `${who}: joint "${k}" is a passive loop joint solved from ${kin.closer?.drivers.join(', ') || 'its driver'} and takes no value of its own.`);
      if (v === null) continue;
      if (typeof v !== 'number' || !Number.isFinite(v)) throw refusal('VALUE', `${who}: joint "${k}" needs a number (${j.type === 'prismatic' ? 'mm' : 'degrees'}), not ${JSON.stringify(v)}.`);
      given[k] = v;
    }
    const radians: Record<string, number> = o.replace ? {} : { ...inst.joints };
    for (const k of Object.keys(o.joints)) if (o.joints[k] === null) delete radians[k];
    Object.assign(radians, jointValuesIn(kin.tree, given));
    for (const k of Object.keys(radians)) radians[k] = Math.round(radians[k] * 1e12) / 1e12;
    const next: PartInstance = { ...inst, joints: radians };
    const why = jointsProblem(next, kin);
    if (why) throw refusal('VALUE', `${why}.`);
    if (!Object.keys(radians).length) delete next.joints;
    return solveDoc({ ...doc, instances: instances.map(i => i.id === inst.id ? next : i) }, instances);
  }
  
  /** The occurrences of a document whose joints are set, with the problem each has (none: the document poses them all). */
  function jointProblemsOf(doc: StudioDoc): { part: string; problem: string }[] {
    const out: { part: string; problem: string }[] = [];
    for (const i of doc.instances ?? []) if (i.joints && !isExplicitlyRigidInstance(i)) { const p = poseOf(i).problem; if (p) out.push({ part: i.id, problem: p }); }
    return out;
  }
  
  const mulV = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
  const applyM = (m: readonly number[], v: readonly number[]): Vec3 => [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
  const unitV = (a: Vec3): Vec3 => { const l = len(a); return l > 0 ? mulV(a, 1 / l) : [0, 0, 1]; };
  const perps = (a: Vec3): [Vec3, Vec3] => {
    const pref: Vec3 = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const e1 = unitV(sub(pref, mulV(a, dot(pref, a))));
    return [e1, cross(a, e1)];
  };
  const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
  
  /** Immediate sub-assembly link id for an occurrence path (`'sub1'` -> `'base'`, `'sub1/lid'` -> `'lid'`). */
  /** Independent driver joint keys in `kin` that move `linkId` relative to `tree.base` (including closed-loop drivers). */
  function upstreamJointKeys(kin: SubKinematics, linkId: string): Set<string> {
    const { tree, closer } = kin;
    const loopAll = closer ? new Set(closer.all) : null;
    const parentOf = new Map<string, Joint>();
    for (const j of tree.joints) parentOf.set(j.child, j);
    const byKey = new Map<string, Joint>(tree.joints.map(j => [j.key, j]));
    const keys = new Set<string>();
    let cur = linkId;
    for (let guard = 0; guard <= tree.links.length; guard++) {
      if (cur === tree.base) break;
      const j = parentOf.get(cur);
      if (!j) break;
      if (j.type !== 'fixed') {
        if (loopAll && loopAll.has(j.key)) {
          for (const d of closer!.drivers) keys.add(d);
        } else {
          let root = j;
          for (let g = 0; root.mimic && g < tree.joints.length; g++) {
            const leader = byKey.get(root.mimic.joint);
            if (!leader) break;
            root = leader;
          }
          if (loopAll && loopAll.has(root.key)) {
            for (const d of closer!.drivers) keys.add(d);
          } else if (root.type !== 'fixed' && !root.mimic && !kin.passiveLoopKeys.has(root.key)) {
            keys.add(root.key);
          }
        }
      }
      cur = j.parent;
    }
    return keys;
  }
  
  /** Whether `part` (`<instId>/...`) lies on an articulated child link of a flexible sub-assembly occurrence. */
  function isFlexibleChildPart(inst: PartInstance, part: string): boolean {
    if (!isFlexibleInstance(inst)) return false;
    const kRes = kinematicsOfSub(inst.doc, SUB_DUMMY);
    if ('problem' in kRes) return false;
    return upstreamJointKeys(kRes.kin, linkOfPart(part)).size > 0;
  }
  
  const toMat3 = (r: ArrayLike<number>): Mat3 => [r[0], r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8]];
  const toVec3 = (v: ArrayLike<number>): Vec3 => [v[0], v[1], v[2]];
  
  /** Transform a `MateFace` by rigid placement `(R, t)`. */
  function transformFace(f: MateFace, R: Mat3, t: Vec3): MateFace {
    if (f.kind === 'plane') {
      return {
        kind: 'plane',
        point: add(applyM(R, f.point), t),
        normal: applyM(R, f.normal),
        ...(f.centre ? { centre: add(applyM(R, f.centre), t) } : {}),
        ...(f.x ? { x: applyM(R, f.x) } : {}),
      };
    }
    if (f.kind === 'sphere') return { ...f, point: add(applyM(R, f.point), t) };
    if (f.kind === 'circle') {
      return {
        ...f,
        point: add(applyM(R, f.point), t),
        axis: applyM(R, f.axis),
        ...(f.ends ? { ends: [add(applyM(R, f.ends[0]), t), add(applyM(R, f.ends[1]), t)] as [Vec3, Vec3] } : {}),
      };
    }
    if (f.kind === 'curve') return { ...f, point: add(applyM(R, f.point), t), segments: f.segments.map(seg => transformCurveSegment(seg, R, t)) };
    if (f.kind === 'slot') return { ...f, point: add(applyM(R, f.point), t), end: add(applyM(R, f.end), t), axis: applyM(R, f.axis), ...(f.center ? { center: add(applyM(R, f.center), t) } : {}) };
    return { ...f, point: add(applyM(R, f.point), t), axis: applyM(R, f.axis) };
  }
  
  /** Convert a face of `part` read from `inst`'s current `bodyDocOf(inst)` back to canonical `q = 0` sub-assembly frame. */
  function unposeFlexibleFace(inst: PartInstance, part: string, face: MateFace): MateFace {
    if (isExplicitlyRigidInstance(inst) || !inst.joints || poseOf(inst).problem) return face;
    const kRes = kinematicsOfSub(inst.doc, SUB_DUMMY);
    if ('problem' in kRes) return face;
    const closed = closeSubJoints(kRes.kin, inst.joints, SUB_DUMMY);
    if (!closed.ok) return face;
    const motion = forwardKinematics(kRes.kin.tree, closed.values).motions.get(linkOfPart(part));
    if (!motion || still(motion)) return face;
    const inv = invert(motion);
    return transformFace(face, toMat3(inv.R), toVec3(inv.t));
  }
  
  /** Pose a canonical `q = 0` face of `part` on `inst` to joint values `q`. */
  function reposeFlexibleFace(inst: PartInstance, part: string, faceAtQ0: MateFace, q: Readonly<Record<string, number>> | undefined): MateFace {
    if (!q || isExplicitlyRigidInstance(inst)) return faceAtQ0;
    const kRes = kinematicsOfSub(inst.doc, SUB_DUMMY);
    if ('problem' in kRes) return faceAtQ0;
    const closed = closeSubJoints(kRes.kin, q, SUB_DUMMY);
    if (!closed.ok) return faceAtQ0;
    const motion = forwardKinematics(kRes.kin.tree, closed.values).motions.get(linkOfPart(part));
    if (!motion || still(motion)) return faceAtQ0;
    return transformFace(faceAtQ0, toMat3(motion.R), toVec3(motion.t));
  }
  
  const DIR_WEIGHT = 50;
  const DIR_SOLVE_TOL = 1e-4;
  const POS_SOLVE_TOL = 1e-3;
  
  interface PreparedPath {
    segs: CurveSegment[] | null;
    totalLen: number;
    fixedSample?: PathSample;
  }
  
  function preparePathTerm(term: FlexibleTermInput): PreparedPath {
    const segs = mateCurveSegments(term.fixed);
    if (!segs || !segs.length) return { segs: null, totalLen: 0 };
    const totalLen = segmentsLength(segs);
    if (term.mate.pathDistance === undefined && term.mate.pathRatio === undefined) return { segs, totalLen };
    const s = term.mate.pathDistance !== undefined
      ? clamp(term.mate.pathDistance, 0, totalLen)
      : clamp(term.mate.pathRatio!, 0, 1) * totalLen;
    if (term.mate.kind === 'slot') {
      const slotAxis: Vec3 = term.fixed.kind === 'slot' || term.fixed.kind === 'circle'
        ? unitV(term.fixed.axis)
        : perps(unitV((term.fixed as Extract<MateFace, { kind: 'line' }>).axis))[0];
      return {
        segs,
        totalLen,
        fixedSample: evaluatePathAtArcLength(segs, s, 'up-locked', slotAxis),
      };
    }
    const orient = term.mate.orientation ?? 'free';
    const worldUp: Vec3 = term.mate.upVector ?? [0, 0, 1];
    return {
      segs,
      totalLen,
      fixedSample: evaluatePathAtArcLength(segs, s, orient, worldUp, !!term.mate.flip),
    };
  }
  
  function evalSlotError(
    term: FlexibleTermInput,
    worldMoving: MateFace,
    flipOverride?: 1 | -1,
    prepared?: PreparedPath,
  ): { residuals: number[]; dirErr: number; posErr: number } {
    const f = term.fixed;
    const ma = 'axis' in worldMoving ? unitV(worldMoving.axis) : [0, 0, 1] as Vec3;
    let slotAxis: Vec3;
    if (f.kind === 'slot' || f.kind === 'circle') {
      slotAxis = unitV(f.axis);
    } else if (f.kind === 'line') {
      const lineDir = unitV(f.axis);
      const perp = sub(ma, mulV(lineDir, dot(ma, lineDir)));
      slotAxis = len(perp) > 1e-6 ? unitV(perp) : perps(lineDir)[0];
    } else {
      slotAxis = 'axis' in f ? unitV(f.axis) : [0, 0, 1];
    }
    const s = flipOverride ?? (term.mate.flip !== undefined ? (term.mate.flip ? -1 : 1) : (dot(ma, slotAxis) >= 0 ? 1 : -1));
    const dn = sub(ma, mulV(slotAxis, s));
    const prep = prepared ?? preparePathTerm(term);
    const segs = prep.segs;
    const target = !segs || !segs.length
      ? f.point
      : (prep.fixedSample ?? evaluatePathAtArcLength(segs, projectPointOntoSegments(segs, worldMoving.point).s, 'up-locked', slotAxis)).point;
    const [e1, e2] = perps(slotAxis);
    const dp = sub(worldMoving.point, target);
    const p1 = dot(dp, e1), p2 = dot(dp, e2);
    return {
      residuals: [dn[0] * DIR_WEIGHT, dn[1] * DIR_WEIGHT, dn[2] * DIR_WEIGHT, p1, p2],
      dirErr: len(dn),
      posErr: Math.hypot(p1, p2),
    };
  }
  
  function evalPathError(
    term: FlexibleTermInput,
    worldMoving: MateFace,
    prepared?: PreparedPath,
  ): { residuals: number[]; dirErr: number; posErr: number } {
    const mp = worldMoving as Extract<MateFace, { kind: 'plane' }>;
    const prep = prepared ?? preparePathTerm(term);
    const segs = prep.segs;
    if (!segs || !segs.length) {
      const dp = sub(mp.point, term.fixed.point);
      return { residuals: [dp[0], dp[1], dp[2]], dirErr: 0, posErr: len(dp) };
    }
    const orient = term.mate.orientation ?? 'free';
    const sample = prep.fixedSample ?? (() => {
      const proj = projectPointOntoSegments(segs, mp.point);
      const worldUp: Vec3 = term.mate.upVector ?? [0, 0, 1];
      return evaluatePathAtArcLength(segs, proj.s, orient, worldUp, !!term.mate.flip);
    })();
    const dp = sub(mp.point, sample.point);
    const res: number[] = [dp[0], dp[1], dp[2]];
    let dirErr = 0;
    if (orient !== 'free') {
      const dn = sub(mp.normal, sample.normal);
      const dx = mp.x ? sub(mp.x, sample.tangent) : [0, 0, 0] as Vec3;
      res.push(
        dn[0] * DIR_WEIGHT, dn[1] * DIR_WEIGHT, dn[2] * DIR_WEIGHT,
        dx[0] * DIR_WEIGHT, dx[1] * DIR_WEIGHT, dx[2] * DIR_WEIGHT,
      );
      dirErr = Math.max(len(dn), len(dx));
    }
    return { residuals: res, dirErr, posErr: len(dp) };
  }
  
  function evalMateError(term: FlexibleTermInput, worldMoving: MateFace, flipOverride?: 1 | -1, preparedPath?: PreparedPath): { residuals: number[]; dirErr: number; posErr: number } {
    const f = term.fixed, m = worldMoving, k = term.mate.kind;
    const res: number[] = [];
    let dirErr = 0, posErr = 0;
  
    if (k === 'path') {
      return evalPathError(term, m, preparedPath);
    }
    if (k === 'slot') {
      return evalSlotError(term, m, flipOverride, preparedPath);
    }
  
    if (k === 'fastened') {
      const fp = f as Extract<MateFace, { kind: 'plane' }>, mp = m as Extract<MateFace, { kind: 'plane' }>;
      const wantN = term.mate.flip ? mulV(fp.normal, -1) : fp.normal;
      const dn = sub(mp.normal, wantN), dx = fp.x && mp.x ? sub(mp.x, fp.x) : [0, 0, 0] as Vec3, dp = sub(mp.point, fp.point);
      res.push(dn[0] * DIR_WEIGHT, dn[1] * DIR_WEIGHT, dn[2] * DIR_WEIGHT, dx[0] * DIR_WEIGHT, dx[1] * DIR_WEIGHT, dx[2] * DIR_WEIGHT, dp[0], dp[1], dp[2]);
      dirErr = Math.max(len(dn), len(dx)); posErr = len(dp);
      return { residuals: res, dirErr, posErr };
    }
    if (k === 'universal') {
      const fp = f as Extract<MateFace, { kind: 'plane' }>, mp = m as Extract<MateFace, { kind: 'plane' }>;
      const dPerp = dot(mp.normal, fp.normal), dp = sub(mp.point, fp.point);
      res.push(dPerp * DIR_WEIGHT, dp[0], dp[1], dp[2]);
      dirErr = Math.abs(dPerp); posErr = len(dp);
      return { residuals: res, dirErr, posErr };
    }
    if (f.kind === 'sphere' && m.kind === 'sphere') {
      const dp = sub(m.point, f.point);
      res.push(dp[0], dp[1], dp[2]);
      posErr = len(dp);
      return { residuals: res, dirErr, posErr };
    }
    if (f.kind === 'plane' && m.kind === 'plane') {
      const aligned = planesAligned(term.mate);
      if (k === 'angle') {
        const w = aligned ? f.normal : mulV(f.normal, -1), rad = (term.mate.angle ?? 0) * DEG;
        if (rad < 1e-6 || Math.abs(rad - Math.PI) < 1e-6) {
          const want = rad < 1e-6 ? w : mulV(w, -1), dn = sub(m.normal, want);
          res.push(dn[0] * DIR_WEIGHT, dn[1] * DIR_WEIGHT, dn[2] * DIR_WEIGHT);
          dirErr = len(dn);
        } else {
          const d = clamp(dot(m.normal, w), -1, 1), err = Math.acos(d) - rad;
          res.push(err * DIR_WEIGHT);
          dirErr = Math.abs(err);
        }
        return { residuals: res, dirErr, posErr };
      }
      const wantN = aligned ? f.normal : mulV(f.normal, -1), dn = sub(m.normal, wantN);
      const wantDist = k === 'distance' ? (term.mate.distance ?? 0) : 0;
      const off = dot(sub(m.point, f.point), f.normal) - wantDist;
      res.push(dn[0] * DIR_WEIGHT, dn[1] * DIR_WEIGHT, dn[2] * DIR_WEIGHT, off);
      dirErr = len(dn); posErr = Math.abs(off);
      return { residuals: res, dirErr, posErr };
    }
    if (k === 'tangent') {
      const side = term.mate.flip ? -1 : 1;
      if (f.kind === 'plane' && (m.kind === 'cylinder' || m.kind === 'sphere')) {
        const off = dot(sub(m.point, f.point), f.normal) - side * m.radius;
        if (m.kind === 'cylinder') { const d = dot(m.axis, f.normal); res.push(d * DIR_WEIGHT); dirErr = Math.abs(d); }
        res.push(off); posErr = Math.abs(off);
        return { residuals: res, dirErr, posErr };
      }
      if ((f.kind === 'cylinder' || f.kind === 'sphere') && m.kind === 'plane') {
        const off = dot(sub(f.point, m.point), m.normal) + side * f.radius;
        if (f.kind === 'cylinder') { const d = dot(f.axis, m.normal); res.push(d * DIR_WEIGHT); dirErr = Math.abs(d); }
        res.push(off); posErr = Math.abs(off);
        return { residuals: res, dirErr, posErr };
      }
      if (f.kind === 'cylinder' && m.kind === 'cylinder') {
        const s = flipOverride ?? (dot(m.axis, f.axis) >= 0 ? 1 : -1), dn = sub(m.axis, mulV(f.axis, s));
        const [e1, e2] = perps(unitV(f.axis)), dp = sub(m.point, f.point);
        const inside = (f.outer !== m.outer) !== !!term.mate.flip, want = inside ? Math.abs(f.radius - m.radius) : f.radius + m.radius;
        const dist = Math.hypot(dot(dp, e1), dot(dp, e2)) - want;
        res.push(dn[0] * DIR_WEIGHT, dn[1] * DIR_WEIGHT, dn[2] * DIR_WEIGHT, dist);
        dirErr = len(dn); posErr = Math.abs(dist);
        return { residuals: res, dirErr, posErr };
      }
    }
    // Axial pairs (concentric, cylindrical, cylinder/line/circle/cone).
    if ('axis' in f && 'axis' in m) {
      const fa = unitV(f.axis), ma = unitV(m.axis);
      const s = flipOverride ?? ((k === 'concentric' || k === 'screw') && term.mate.flip !== undefined ? (term.mate.flip ? -1 : 1) : (dot(ma, fa) >= 0 ? 1 : -1));
      const dn = sub(ma, mulV(fa, s)), [e1, e2] = perps(fa), dp = sub(m.point, f.point);
      const p1 = dot(dp, e1), p2 = dot(dp, e2);
      res.push(dn[0] * DIR_WEIGHT, dn[1] * DIR_WEIGHT, dn[2] * DIR_WEIGHT, p1, p2);
      dirErr = len(dn); posErr = Math.hypot(p1, p2);
      return { residuals: res, dirErr, posErr };
    }
    if (f.kind === 'plane' && m.kind === 'line') {
      const p = dot(m.axis, f.normal), off = dot(sub(m.point, f.point), f.normal);
      res.push(p * DIR_WEIGHT, off);
      dirErr = Math.abs(p); posErr = Math.abs(off);
      return { residuals: res, dirErr, posErr };
    }
    if (f.kind === 'line' && m.kind === 'plane') {
      const p = dot(f.axis, m.normal), off = dot(sub(f.point, m.point), m.normal);
      res.push(p * DIR_WEIGHT, off);
      dirErr = Math.abs(p); posErr = Math.abs(off);
      return { residuals: res, dirErr, posErr };
    }
    return { residuals: res, dirErr, posErr };
  }
  
  /** Small dense linear solve `A x = b` via Gaussian elimination with partial pivoting. */
  function solveDenseLinear(A: number[][], b: number[]): number[] | null {
    const n = b.length;
    const M = A.map((row, i) => [...row, b[i]]);
    for (let col = 0; col < n; col++) {
      let piv = col, best = Math.abs(M[col][col]);
      for (let r = col + 1; r < n; r++) {
        const v = Math.abs(M[r][col]);
        if (v > best) { best = v; piv = r; }
      }
      if (best < 1e-14) return null;
      if (piv !== col) [M[col], M[piv]] = [M[piv], M[col]];
      const diag = M[col][col];
      for (let r = col + 1; r < n; r++) {
        const f = M[r][col] / diag;
        if (f === 0) continue;
        for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
      }
    }
    const x = new Array<number>(n).fill(0);
    for (let i = n - 1; i >= 0; i--) {
      let s = M[i][n];
      for (let c = i + 1; c < n; c++) s -= M[i][c] * x[c];
      x[i] = s / M[i][i];
    }
    return x;
  }
  
  /**
   * Solve internal joint values `q` (and optionally remaining free host DOFs left by `baseTerms`)
   * for a flexible sub-assembly occurrence to satisfy parent assembly `childTerms`.
   */
  function solveFlexibleOccurrenceMates(params: {
    inst: PartInstance;
    R: Mat3;
    t: Vec3;
    baseTerms: readonly FlexibleTermInput[];
    childTerms: readonly FlexibleTermInput[];
    allowHostFreeDof: boolean;
    partName: string;
  }): FlexibleSolveOutput {
    const { inst, R, t, baseTerms, childTerms, allowHostFreeDof, partName } = params;
    const kRes = kinematicsOfSub(inst.doc, partName);
    if ('problem' in kRes) return { R, t, joints: inst.joints, problems: [] };
    const { kin } = kRes;
    const { tree } = kin;
    const driverSet = new Set(kin.driverKeys);
  
    const freeJoints = tree.joints.filter(j => driverSet.has(j.key));
    const qBase: Record<string, number> = {};
    for (const j of freeJoints) {
      const raw = inst.joints?.[j.key] ?? 0;
      const lo = j.limit?.lower ?? -Infinity, hi = j.limit?.upper ?? Infinity;
      qBase[j.key] = clamp(raw, lo, hi);
    }
    const activeKeySet = new Set<string>();
    for (const ct of childTerms) for (const k of upstreamJointKeys(kin, linkOfPart(ct.mate.b.part))) activeKeySet.add(k);
    const activeJoints = freeJoints.filter(j => activeKeySet.has(j.key));
    if (!activeJoints.length) return { R, t, joints: inst.joints, problems: [] };
  
    const preparedPaths = new Map<FlexibleTermInput, PreparedPath>();
    for (const term of [...baseTerms, ...childTerms]) {
      if (term.mate.kind === 'path' || term.mate.kind === 'slot') preparedPaths.set(term, preparePathTerm(term));
    }
  
    // Reference residual count at q=0 so unreachable/past-toggle loop trials return a dimension-consistent penalty vector
    const sampleResCount = new Map<readonly FlexibleTermInput[], number>();
    let warmLoopValues: Record<string, number> | undefined;
  
    const evalAll = (RCur: Mat3, tCur: Vec3, qVec: readonly number[], terms: readonly FlexibleTermInput[], flips?: (1 | -1 | undefined)[]) => {
      const qMap: Record<string, number> = { ...qBase };
      for (let i = 0; i < activeJoints.length; i++) qMap[activeJoints[i].key] = qVec[i];
      const closed = closeSubJoints(kin, qMap, partName, warmLoopValues);
      if (!closed.ok) {
        const mCount = sampleResCount.get(terms) ?? Math.max(1, terms.length * 4);
        const allRes = new Array<number>(mCount).fill(1e6);
        const perTerm = terms.map(() => ({ residuals: [1e6], dirErr: 1e6, posErr: 1e6 }));
        return { allRes, cost: 1e18, maxDir: 1e6, maxPos: 1e6, perTerm, closedValues: undefined as Record<string, number> | undefined };
      }
      const fk = forwardKinematics(tree, closed.values);
      // Also penalize passive/mimic joint limit violations inside closed loops during LM search
      let limitPenalty = 0;
      if (kin.closer && fk.outOfLimits.length) {
        for (const lk of fk.outOfLimits) {
          if (driverSet.has(lk)) continue;
          const lj = tree.joints.find(x => x.key === lk);
          if (!lj?.limit) continue;
          const val = fk.values[lk];
          const over = lj.limit.lower !== undefined && val < lj.limit.lower
            ? lj.limit.lower - val
            : lj.limit.upper !== undefined && val > lj.limit.upper
              ? val - lj.limit.upper
              : 0;
          limitPenalty += 1e6 * (over * over + over);
        }
      }
      const allRes: number[] = [];
      let maxDir = 0, maxPos = 0, cost = limitPenalty;
      const perTerm = terms.map((term, ti) => {
        const m = fk.motions.get(linkOfPart(term.mate.b.part));
        const dR: Mat3 = m ? [m.R[0], m.R[1], m.R[2], m.R[3], m.R[4], m.R[5], m.R[6], m.R[7], m.R[8]] : [1, 0, 0, 0, 1, 0, 0, 0, 1];
        const dt: Vec3 = m ? [m.t[0], m.t[1], m.t[2]] : [0, 0, 0];
        const wR = matMul(RCur, dR), wt = add(applyM(RCur, dt), tCur);
        const ev = evalMateError(term, transformFace(term.moving, wR, wt), flips?.[ti], preparedPaths.get(term));
        for (const r of ev.residuals) { allRes.push(r); cost += r * r; }
        if (ev.dirErr > maxDir) maxDir = ev.dirErr;
        if (ev.posErr > maxPos) maxPos = ev.posErr;
        return ev;
      });
      if (!sampleResCount.has(terms)) sampleResCount.set(terms, allRes.length);
      return { allRes, cost, maxDir, maxPos, perTerm, closedValues: closed.values };
    };
  
    const clampJoints = (qVec: number[]) => qVec.map((v, i) => clamp(v, activeJoints[i].limit?.lower ?? -Infinity, activeJoints[i].limit?.upper ?? Infinity));
  
    const runJointLM = (seed: number[]): { q: number[]; cost: number; maxDir: number; maxPos: number } => {
      warmLoopValues = undefined;
      let q = clampJoints(seed);
      let cur = evalAll(R, t, q, childTerms);
      if (cur.closedValues) warmLoopValues = cur.closedValues;
      if (cur.maxDir < 1e-8 && cur.maxPos < 1e-7) return { q, cost: cur.cost, maxDir: cur.maxDir, maxPos: cur.maxPos };
      let lambda = 1e-4;
      const k = activeJoints.length;
      for (let iter = 0; iter < 50; iter++) {
        if (cur.maxDir < 1e-7 && cur.maxPos < 1e-6) break;
        const m = cur.allRes.length;
        if (!m) break;
        const J: number[][] = Array.from({ length: m }, () => new Array<number>(k).fill(0));
        for (let c = 0; c < k; c++) {
          const eps = activeJoints[c].type === 'prismatic' ? 1e-4 : 1e-6;
          const qp = q.slice(); qp[c] += eps;
          const rp = evalAll(R, t, qp, childTerms).allRes;
          for (let r = 0; r < m; r++) J[r][c] = (rp[r] - cur.allRes[r]) / eps;
        }
        const H: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
        const g = new Array<number>(k).fill(0);
        for (let c1 = 0; c1 < k; c1++) {
          let s = 0; for (let r = 0; r < m; r++) s += J[r][c1] * cur.allRes[r];
          g[c1] = -s;
          for (let c2 = c1; c2 < k; c2++) {
            let sum = 0; for (let r = 0; r < m; r++) sum += J[r][c1] * J[r][c2];
            H[c1][c2] = sum; H[c2][c1] = sum;
          }
          H[c1][c1] += lambda;
        }
        const step = solveDenseLinear(H, g);
        if (!step) { lambda *= 10; continue; }
        let accepted = false;
        for (const alpha of [1, 0.5, 0.25, 0.1]) {
          const cand = clampJoints(q.map((v, i) => v + alpha * step[i]));
          const next = evalAll(R, t, cand, childTerms);
          if (next.cost < cur.cost - 1e-16) {
            q = cand; cur = next; if (next.closedValues) warmLoopValues = next.closedValues; lambda = Math.max(1e-7, lambda * 0.3); accepted = true; break;
          }
        }
        if (!accepted) {
          lambda *= 10;
          if (lambda > 1e8) break;
        }
      }
      return { q, cost: cur.cost, maxDir: cur.maxDir, maxPos: cur.maxPos };
    };
  
    const q0 = activeJoints.map(j => qBase[j.key]);
    const seeds: number[][] = [q0];
    if (activeJoints.some(j => qBase[j.key] !== 0)) seeds.push(activeJoints.map(() => 0));
    if (activeJoints.length === 1) {
      const j = activeJoints[0], lo = j.limit?.lower ?? -Math.PI, hi = j.limit?.upper ?? Math.PI;
      if (j.type === 'prismatic') seeds.push([clamp((lo + hi) / 2, lo, hi)]);
      else {
        const offsets = kin.closer
          ? [0.25, -0.25, 0.5, -0.5, 0.85, -0.85, Math.PI / 2, -Math.PI / 2, Math.PI, -Math.PI]
          : [Math.PI / 2, -Math.PI / 2, Math.PI, -Math.PI];
        for (const a of offsets) seeds.push([clamp(qBase[j.key] + a, lo, hi)]);
      }
    } else {
      const jointTarget = (j: Joint, sign: 1 | -1, mag: number): number => {
        const lo = j.limit?.lower ?? -Infinity, hi = j.limit?.upper ?? Infinity;
        if (j.type === 'prismatic') {
          if (Number.isFinite(lo) && Number.isFinite(hi)) {
            const mid = 0.5 * (lo + hi), half = 0.5 * (hi - lo);
            return clamp(mid + sign * 0.5 * half, lo, hi);
          }
          return clamp(qBase[j.key] + sign * 25, lo, hi);
        }
        return clamp(qBase[j.key] + sign * mag, lo, hi);
      };
      for (const mag of [Math.PI / 2, 2.2]) {
        seeds.push(activeJoints.map(j => jointTarget(j, 1, mag)));
        seeds.push(activeJoints.map(j => jointTarget(j, -1, mag)));
        seeds.push(activeJoints.map((j, idx) => jointTarget(j, idx % 2 === 0 ? 1 : -1, mag)));
        seeds.push(activeJoints.map((j, idx) => jointTarget(j, idx % 2 === 0 ? -1 : 1, mag)));
      }
      for (let idx = 0; idx < activeJoints.length; idx++) {
        const sPlus = q0.slice();
        sPlus[idx] = jointTarget(activeJoints[idx], 1, Math.PI / 2);
        seeds.push(sPlus);
        const sMinus = q0.slice();
        sMinus[idx] = jointTarget(activeJoints[idx], -1, Math.PI / 2);
        seeds.push(sMinus);
      }
    }
    let best = runJointLM(seeds[0]);
    for (let i = 1; i < seeds.length; i++) {
      if (best.maxDir <= DIR_SOLVE_TOL && best.maxPos <= POS_SOLVE_TOL) break;
      const cand = runJointLM(seeds[i]);
      if (cand.cost < best.cost) best = cand;
    }
  
    let finalR = R, finalT = t, finalQ = best.q;
  
    // Stage 2: If host still had free DOFs left by `baseTerms` (and not grounded), co-optimize host delta + internal joints.
    if (allowHostFreeDof && (best.maxDir > DIR_SOLVE_TOL || best.maxPos > POS_SOLVE_TOL)) {
      const combined = [...baseTerms, ...childTerms];
      let pVec = [0, 0, 0, 0, 0, 0, ...finalQ]; // [dx, dy, dz, wx, wy, wz, ...q]
      const makeRt = (p: readonly number[]): { R: Mat3; t: Vec3 } => {
        const ang = Math.hypot(p[3], p[4], p[5]);
        const dR = ang > 1e-12 ? axisAngle([p[3] / ang, p[4] / ang, p[5] / ang], ang) : [1, 0, 0, 0, 1, 0, 0, 0, 1] as Mat3;
        return { R: matMul(dR, R), t: [t[0] + p[0], t[1] + p[1], t[2] + p[2]] };
      };
      const evalCombo = (p: readonly number[]) => {
        const rt = makeRt(p);
        return evalAll(rt.R, rt.t, p.slice(6), combined);
      };
      const clampCombo = (p: number[]) => [...p.slice(0, 6), ...clampJoints(p.slice(6))];
      let cur = evalCombo(pVec), lambda = 1e-3;
      const dim = pVec.length;
      for (let iter = 0; iter < 50; iter++) {
        if (cur.maxDir < 1e-7 && cur.maxPos < 1e-6) break;
        const m = cur.allRes.length;
        if (!m) break;
        const J: number[][] = Array.from({ length: m }, () => new Array<number>(dim).fill(0));
        for (let c = 0; c < dim; c++) {
          const eps = c < 3 ? 1e-4 : c < 6 ? 1e-6 : (activeJoints[c - 6].type === 'prismatic' ? 1e-4 : 1e-6);
          const pp = pVec.slice(); pp[c] += eps;
          const rp = evalCombo(pp).allRes;
          for (let r = 0; r < m; r++) J[r][c] = (rp[r] - cur.allRes[r]) / eps;
        }
        const H: number[][] = Array.from({ length: dim }, () => new Array<number>(dim).fill(0));
        const g = new Array<number>(dim).fill(0);
        for (let c1 = 0; c1 < dim; c1++) {
          let s = 0; for (let r = 0; r < m; r++) s += J[r][c1] * cur.allRes[r];
          g[c1] = -s;
          for (let c2 = c1; c2 < dim; c2++) {
            let sum = 0; for (let r = 0; r < m; r++) sum += J[r][c1] * J[r][c2];
            H[c1][c2] = sum; H[c2][c1] = sum;
          }
          H[c1][c1] += lambda;
        }
        const step = solveDenseLinear(H, g);
        if (!step) { lambda *= 10; continue; }
        let accepted = false;
        for (const alpha of [1, 0.5, 0.25, 0.1]) {
          const cand = clampCombo(pVec.map((v, i) => v + alpha * step[i]));
          const next = evalCombo(cand);
          if (next.cost < cur.cost - 1e-16) {
            pVec = cand; cur = next; lambda = Math.max(1e-7, lambda * 0.3); accepted = true; break;
          }
        }
        if (!accepted) {
          lambda *= 10;
          if (lambda > 1e8) break;
        }
      }
      const baseOk = cur.perTerm.slice(0, baseTerms.length).every(ev => ev.dirErr <= DIR_SOLVE_TOL && ev.posErr <= POS_SOLVE_TOL);
      const prevChildCost = best.cost;
      const newChildCost = evalAll(makeRt(pVec).R, makeRt(pVec).t, pVec.slice(6), childTerms).cost;
      if (baseOk && newChildCost < prevChildCost) {
        const rt = makeRt(pVec);
        finalR = rt.R; finalT = rt.t; finalQ = pVec.slice(6);
      }
    }
  
    warmLoopValues = undefined;
    const finalCheck = evalAll(finalR, finalT, finalQ, childTerms);
    const problems: { mate: string; reason: string }[] = [];
    for (let i = 0; i < childTerms.length; i++) {
      const ev = finalCheck.perTerm[i], term = childTerms[i];
      if (ev.dirErr <= DIR_SOLVE_TOL && ev.posErr <= POS_SOLVE_TOL) continue;
      const termJointKeys = upstreamJointKeys(kin, linkOfPart(term.mate.b.part));
      const hitLimit = activeJoints.find((j, idx) => termJointKeys.has(j.key) && (
        (j.limit?.lower !== undefined && Math.abs(finalQ[idx] - j.limit.lower) < 1e-4)
        || (j.limit?.upper !== undefined && Math.abs(finalQ[idx] - j.limit.upper) < 1e-4)
      ));
      const gap = ev.posErr > POS_SOLVE_TOL
        ? `${Math.round(ev.posErr * 1000) / 1000} mm`
        : `${Math.round((term.mate.kind === 'angle' ? ev.dirErr / DEG : Math.min(180, Math.asin(Math.min(1, ev.dirErr / 2)) * 2 / DEG)) * 1000) / 1000}°`;
      const reason = hitLimit
        ? `Conflicts with ${partName}'s joint "${hitLimit.key}" limits: ${term.mate.b.part} cannot reach ${term.label} (${gap} away).`
        : inst.grounded && baseTerms.length === 0 && i === 0
          ? `${partName} is fixed: articulating ${partName}'s internal joints cannot reach ${term.label} (${term.mate.b.part} stays ${gap} away).`
          : `Conflicts with the mates before it: articulating ${partName}'s internal joints leaves ${term.mate.b.part} ${gap} from ${term.label}.`;
      problems.push({ mate: term.mate.id, reason });
    }
  
    if (problems.length && childTerms.length === problems.length) {
      return { R, t, joints: inst.joints, problems };
    }
  
    const nextJoints: Record<string, number> = { ...qBase };
    for (let i = 0; i < activeJoints.length; i++) {
      const v = Math.round(finalQ[i] * 1e12) / 1e12;
      nextJoints[activeJoints[i].key] = Math.abs(v) < 1e-12 ? 0 : v;
    }
    const hasAny = Object.values(nextJoints).some(v => Math.abs(v) >= 1e-12);
    let normalized: Record<string, number> | undefined;
    if (hasAny) {
      normalized = {};
      for (const [k, v] of Object.entries(nextJoints)) if (Math.abs(v) >= 1e-12) normalized[k] = v;
    }
    const sameAsBefore = (() => {
      const prev = inst.joints;
      const keys = new Set([...Object.keys(prev ?? {}), ...Object.keys(normalized ?? {})]);
      for (const k of keys) if (Math.abs((prev?.[k] ?? 0) - (normalized?.[k] ?? 0)) > 1e-9) return false;
      return true;
    })();
    return { R: finalR, t: finalT, joints: sameAsBefore ? inst.joints : normalized, problems };
  }
  
  return { subassemblyTreeOf, instanceJointsOf, jointsOfInstance, poseOf, bodyDocOf, setInstanceRigidity, setInstanceJoints, jointProblemsOf, isFlexibleChildPart, transformFace, unposeFlexibleFace, reposeFlexibleFace, solveFlexibleOccurrenceMates };
}
