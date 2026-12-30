// Lowers declarative BaroCAD `mate` declarations into `@barocss/cad-model/robot` `doc.robot`
// (`RobotSettings`) and export-ready `JointTree` + `partOf` + dynamics options (#4419, #3459).
import type { StudioDoc } from '@barocss/cad-model/doc';
import type { BodyResult } from '@barocss/cad-model/engine';
import {
  jointSettingsIn,
  type Joint,
  type JointSettings,
  type JointTree,
  type JointType,
  type Link,
  type Loop,
  type MjcfExportOptions,
  type RobotIssue,
  type RobotSettings,
  type UrdfExportOptions,
  type UrdfPart,
} from '@barocss/cad-model/robot';
import type { BarocadCompileSuccess, BarocadMateSpec } from '../types.js';

/** Default export-ready effort (N·m) and velocity (deg/s) for revolute/continuous joints when omitted in `.barocad`. */
export const DEFAULT_REVOLUTE_EFFORT_NM = 50;
export const DEFAULT_REVOLUTE_VELOCITY_DEG_S = 180;
/** Default export-ready effort (N) and velocity (mm/s) for prismatic joints when omitted in `.barocad`. */
export const DEFAULT_PRISMATIC_EFFORT_N = 500;
export const DEFAULT_PRISMATIC_VELOCITY_MM_S = 500;

const ROOT_NAME_PREF_RE = /(?:^|[_.-])(base|chassis|ground|frame|root)(?:$|[_.-])/i;

type Vec3 = [number, number, number];

function axisVector(axis?: 'x' | 'y' | 'z'): Vec3 {
  if (axis === 'x') return [1, 0, 0];
  if (axis === 'y') return [0, 1, 0];
  return [0, 0, 1];
}

function negateAxis(v: Vec3): Vec3 {
  return [v[0] === 0 ? 0 : -v[0], v[1] === 0 ? 0 : -v[1], v[2] === 0 ? 0 : -v[2]];
}

interface LoweredEdge {
  readonly mate: BarocadMateSpec;
  readonly parent: string;
  readonly child: string;
  readonly reversed: boolean;
}

interface SpanningPlan {
  readonly base: string;
  readonly order: readonly string[];
  readonly treeEdges: readonly LoweredEdge[];
  readonly loopMates: readonly BarocadMateSpec[];
  readonly disconnectedParts: readonly string[];
}

function buildKinematicSpanningPlan(
  matesList: readonly BarocadMateSpec[],
  explicitBase?: string,
): SpanningPlan | null {
  if (matesList.length === 0) return null;

  const partOrder: string[] = [];
  const seenPart = new Set<string>();
  const addPart = (p: string): void => {
    if (!seenPart.has(p)) {
      seenPart.add(p);
      partOrder.push(p);
    }
  };
  const kinematicMates: BarocadMateSpec[] = [];
  const inDegree = new Map<string, number>();

  for (const m of matesList) {
    addPart(m.partA);
    addPart(m.partB);
    if (m.kind === 'gear') continue;
    kinematicMates.push(m);
    inDegree.set(m.partB, (inDegree.get(m.partB) ?? 0) + 1);
    if (!inDegree.has(m.partA)) inDegree.set(m.partA, 0);
  }

  // Deterministic root base selection: explicitBase -> inDegree===0 matching base/chassis/ground/frame/root -> any matching base/chassis/ground/frame/root -> first inDegree===0 -> first declared
  let base: string;
  if (explicitBase && seenPart.has(explicitBase)) {
    base = explicitBase;
  } else {
    const zeroIn = partOrder.filter((p) => (inDegree.get(p) ?? 0) === 0);
    const preferredZero = zeroIn.find((p) => ROOT_NAME_PREF_RE.test(p));
    const preferredAny = partOrder.find((p) => ROOT_NAME_PREF_RE.test(p));
    base = preferredZero ?? preferredAny ?? zeroIn[0] ?? partOrder[0];
  }

  // Undirected adjacency list preserving mate declaration order
  const adj = new Map<string, { neighbor: string; mate: BarocadMateSpec; reversed: boolean }[]>();
  for (const p of partOrder) adj.set(p, []);
  for (const m of kinematicMates) {
    adj.get(m.partA)!.push({ neighbor: m.partB, mate: m, reversed: false });
    adj.get(m.partB)!.push({ neighbor: m.partA, mate: m, reversed: true });
  }

  // Deterministic BFS spanning tree rooted at `base` (guaranteed acyclic)
  const visited = new Set<string>([base]);
  const order: string[] = [base];
  const treeEdges: LoweredEdge[] = [];
  const usedMateIds = new Set<string>();

  for (let i = 0; i < order.length; i++) {
    const cur = order[i];
    for (const edge of adj.get(cur) ?? []) {
      if (visited.has(edge.neighbor)) continue;
      visited.add(edge.neighbor);
      order.push(edge.neighbor);
      treeEdges.push({
        mate: edge.mate,
        parent: cur,
        child: edge.neighbor,
        reversed: edge.reversed,
      });
      usedMateIds.add(edge.mate.id);
    }
  }

  const loopMates = kinematicMates.filter(
    (m) => !usedMateIds.has(m.id) && visited.has(m.partA) && visited.has(m.partB),
  );
  const disconnectedParts = partOrder.filter((p) => !visited.has(p));

  return { base, order, treeEdges, loopMates, disconnectedParts };
}

function jointSettingsForMate(mate: BarocadMateSpec): readonly [string, JointSettings][] {
  if (mate.kind === 'fastened' || mate.kind === 'gear') return [];
  if (mate.kind === 'revolute') {
    const effortNmm = (mate.effort ?? DEFAULT_REVOLUTE_EFFORT_NM) * 1000;
    const velocityDegS = mate.velocity ?? DEFAULT_REVOLUTE_VELOCITY_DEG_S;
    const entry: JointSettings = {
      ...(mate.limits ? { lower: mate.limits[0], upper: mate.limits[1] } : {}),
      effort: effortNmm,
      velocity: velocityDegS,
    };
    return [[mate.id, entry]];
  }
  if (mate.kind === 'slider') {
    const effortN = mate.effort ?? DEFAULT_PRISMATIC_EFFORT_N;
    const velocityMmS = mate.velocity ?? DEFAULT_PRISMATIC_VELOCITY_MM_S;
    const entry: JointSettings = {
      ...(mate.limits ? { lower: mate.limits[0], upper: mate.limits[1] } : {}),
      effort: effortN,
      velocity: velocityMmS,
    };
    return [[mate.id, entry]];
  }
  // cylindrical -> 2-DOF serial chain (#0 prismatic along axis, #1 continuous about axis)
  const slideEntry: JointSettings = {
    ...(mate.limits ? { lower: mate.limits[0], upper: mate.limits[1] } : {}),
    effort: mate.effort ?? DEFAULT_PRISMATIC_EFFORT_N,
    velocity: mate.velocity ?? DEFAULT_PRISMATIC_VELOCITY_MM_S,
  };
  const spinEntry: JointSettings = {
    effort: (mate.effort ?? DEFAULT_REVOLUTE_EFFORT_NM) * 1000,
    velocity: mate.velocity ?? DEFAULT_REVOLUTE_VELOCITY_DEG_S,
  };
  return [
    [`${mate.id}#0`, slideEntry],
    [`${mate.id}#1`, spinEntry],
  ];
}

/** Lowers parsed `.barocad` `mate` specs into a valid `StudioDoc['robot']` (`RobotSettings`) record. */
export function lowerBarocadMatesToRobotSettings(
  matesList: readonly BarocadMateSpec[],
  explicitBase?: string,
): RobotSettings | undefined {
  const plan = buildKinematicSpanningPlan(matesList, explicitBase);
  if (!plan) return undefined;

  const joints: Record<string, JointSettings> = {};
  for (const edge of plan.treeEdges) {
    for (const [key, settings] of jointSettingsForMate(edge.mate)) {
      joints[key] = settings;
    }
  }

  return {
    version: 1,
    base: plan.base,
    ...(Object.keys(joints).length > 0 ? { joints } : {}),
  };
}

/** Attaches both `doc.mates` and lowered `doc.robot` onto a compiled `StudioDoc`. */
export function attachMatesAndRobotToDoc(
  doc: StudioDoc,
  matesList: readonly BarocadMateSpec[],
): void {
  if (matesList.length === 0) return;

  type DocMate = NonNullable<StudioDoc['mates']>[number];
  const docMates: DocMate[] = matesList.map((m) => {
    const mateKind: DocMate['kind'] = m.kind === 'fastened'
      ? 'fastened'
      : m.kind === 'cylindrical'
        ? 'cylindrical'
        : m.kind === 'gear'
          ? 'gear'
          : m.kind === 'revolute'
            ? 'concentric'
            : 'coincident';
    const faceRef = m.axis ? `axis:${m.axis}` : 'origin';
    const expressions: Record<string, string> = { barocadKind: m.kind };
    if (m.limits && m.kind !== 'gear') {
      expressions.limitsMin = String(m.limits[0]);
      expressions.limitsMax = String(m.limits[1]);
    }
    if (m.kind === 'gear' && m.ratio !== undefined) {
      expressions.ratio = String(m.ratio);
    }
    if (m.effort !== undefined) expressions.effort = String(m.effort);
    if (m.velocity !== undefined) expressions.velocity = String(m.velocity);
    if (m.damping !== undefined) expressions.damping = String(m.damping);
    return {
      id: m.id,
      kind: mateKind,
      a: {
        part: m.partA,
        face: faceRef,
        ...(m.at ? { at: { offset: [m.at[0], m.at[1], m.at[2]] } } : {}),
      },
      b: {
        part: m.partB,
        face: faceRef,
      },
      ...(m.kind === 'gear'
        ? {
            ratio: Math.abs(m.ratio ?? 1),
            ...(m.ratio !== undefined && m.ratio > 0 ? { reverse: true } : {}),
          }
        : {}),
      expressions,
    };
  });
  doc.mates = docMates;

  const robot = lowerBarocadMatesToRobotSettings(matesList);
  if (robot) {
    doc.robot = robot;
  }
}

/** Lowers `.barocad` mates + optional `RobotSettings` into an export-ready `@barocss/cad-model/robot` `JointTree`. */
export function lowerBarocadMatesToJointTree(
  matesList: readonly BarocadMateSpec[],
  robotSettings?: RobotSettings,
  centroidOf?: (part: string) => readonly [number, number, number] | undefined,
): JointTree {
  const effectiveSettings = robotSettings ?? lowerBarocadMatesToRobotSettings(matesList);
  const plan = buildKinematicSpanningPlan(matesList, effectiveSettings?.base);
  if (!plan) {
    return {
      version: 1,
      base: effectiveSettings?.base ?? 'base',
      links: [],
      joints: [],
      loops: [],
      couplings: [],
      problems: [],
      notes: [],
    };
  }

  const links: Link[] = plan.order.map((id) => ({ id, part: id, name: id }));
  const joints: Joint[] = [];
  const problems: RobotIssue[] = [];
  const notes: RobotIssue[] = [];

  for (const part of plan.disconnectedParts) {
    problems.push({
      code: 'NOT_CONNECTED',
      message: `${part} is not reachable from root base "${plan.base}" through kinematic mates.`,
      parts: [part],
    });
  }

  const limitFor = (key: string, type: JointType, fallback: JointSettings | undefined): Joint['limit'] => {
    const raw = effectiveSettings?.joints?.[key] ?? fallback;
    return raw ? jointSettingsIn(type, raw) : undefined;
  };

  const jointReversed = new Map<string, boolean>();
  for (const edge of plan.treeEdges) {
    const { mate, parent, child, reversed } = edge;
    const rawAxis = axisVector(mate.axis);
    const axis = reversed ? negateAxis(rawAxis) : rawAxis;
    const fallbackOrigin = centroidOf?.(child);
    const origin: Vec3 = mate.at
      ? [mate.at[0], mate.at[1], mate.at[2]]
      : fallbackOrigin
        ? [fallbackOrigin[0], fallbackOrigin[1], fallbackOrigin[2]]
        : [0, 0, 0];

    if (mate.kind === 'fastened') {
      joints.push({
        key: mate.id,
        type: 'fixed',
        parent,
        child,
        origin,
        axis,
        mates: [mate.id],
      });
      jointReversed.set(mate.id, reversed);
      continue;
    }

    const defaults = new Map(jointSettingsForMate(mate));
    if (mate.kind === 'revolute') {
      const limit = limitFor(mate.id, mate.limits ? 'revolute' : 'continuous', defaults.get(mate.id));
      const type: JointType = limit?.lower !== undefined || limit?.upper !== undefined ? 'revolute' : 'continuous';
      joints.push({
        key: mate.id,
        type,
        parent,
        child,
        origin,
        axis,
        ...(limit ? { limit } : {}),
        mates: [mate.id],
      });
      jointReversed.set(mate.id, reversed);
      continue;
    }

    if (mate.kind === 'slider') {
      const limit = limitFor(mate.id, 'prismatic', defaults.get(mate.id));
      joints.push({
        key: mate.id,
        type: 'prismatic',
        parent,
        child,
        origin,
        axis,
        ...(limit ? { limit } : {}),
        mates: [mate.id],
      });
      jointReversed.set(mate.id, reversed);
      continue;
    }

    // cylindrical: serial prismatic (#0) -> dummy link -> continuous (#1)
    const dummyId = `${child}__1`;
    links.push({ id: dummyId, part: null, name: `${child} (dummy 1)` });
    const k0 = `${mate.id}#0`;
    const k1 = `${mate.id}#1`;
    const lim0 = limitFor(k0, 'prismatic', defaults.get(k0));
    const lim1 = limitFor(k1, 'continuous', defaults.get(k1));
    joints.push({
      key: k0,
      type: 'prismatic',
      parent,
      child: dummyId,
      origin,
      axis,
      ...(lim0 ? { limit: lim0 } : {}),
      mates: [mate.id],
    });
    joints.push({
      key: k1,
      type: 'continuous',
      parent: dummyId,
      child,
      origin,
      axis,
      ...(lim1 ? { limit: lim1 } : {}),
      mates: [mate.id],
    });
    jointReversed.set(k0, reversed);
    jointReversed.set(k1, reversed);
  }

  // Wire gear mate mimic couplings deterministically (guarding against cycles & double-coupling)
  const findDrivingJoint = (partId: string): Joint | undefined => {
    for (let i = joints.length - 1; i >= 0; i--) {
      const j = joints[i];
      if ((j.child === partId || j.child.startsWith(`${partId}__`)) && (j.type === 'revolute' || j.type === 'continuous')) {
        return j;
      }
    }
    return undefined;
  };
  for (const m of matesList) {
    if (m.kind !== 'gear') continue;
    const jA = findDrivingJoint(m.partA);
    const jB = findDrivingJoint(m.partB);
    if (!jA || !jB || jA.key === jB.key) {
      notes.push({
        code: 'GEAR_NOT_COUPLED',
        message: `${m.id}: could not match revolute joints for gear mate between ${m.partA} and ${m.partB}.`,
        mates: [m.id],
        parts: [m.partA, m.partB],
      });
      continue;
    }
    if (jB.mimic) {
      problems.push({
        code: 'COUPLED_TWICE',
        message: `${jB.key} already follows ${jB.mimic.joint}.`,
        mates: [m.id],
        parts: [m.partA, m.partB],
      });
      continue;
    }
    // Check mimic cycle before assigning
    const seen = new Set<string>([jB.key]);
    let cursor: Joint | undefined = jA;
    let cyclic = false;
    while (cursor?.mimic) {
      if (seen.has(cursor.mimic.joint)) {
        cyclic = true;
        break;
      }
      seen.add(cursor.key);
      cursor = joints.find((x) => x.key === cursor!.mimic!.joint);
    }
    if (cyclic) {
      problems.push({
        code: 'COUPLING_CYCLE',
        message: `${jB.key} -> ${jA.key} forms a mimic cycle; coupling skipped.`,
        mates: [m.id],
        joint: jB.key,
      });
      continue;
    }
    const revA = jointReversed.get(jA.key) ?? false;
    const revB = jointReversed.get(jB.key) ?? false;
    const paritySign = revA !== revB ? -1 : 1;
    jB.mimic = { joint: jA.key, multiplier: paritySign * (m.ratio ?? -1), offset: 0 };
  }

  const loops: Loop[] = plan.loopMates.map((m) => ({
    parts: [m.partA, m.partB],
    mates: [m.id],
    freedom: m.kind === 'fastened' ? 0 : m.kind === 'cylindrical' ? 2 : 1,
    message: `${m.partA} and ${m.partB} are closed by extra mate ${m.id} (kept as a loop closure).`,
  }));

  return {
    version: 1,
    base: plan.base,
    links,
    joints,
    loops,
    couplings: [],
    problems,
    notes,
  };
}

export interface BarocadRobotAssembly {
  readonly robot: RobotSettings;
  readonly tree: JointTree;
  readonly partOf: (part: string) => UrdfPart | null;
  readonly urdfOptions: UrdfExportOptions;
  readonly mjcfOptions: MjcfExportOptions;
}

function ownedByOtherLink(
  key: string,
  label: string,
  partId: string,
  allLinkIds: ReadonlySet<string>,
): boolean {
  for (const other of allLinkIds) {
    if (other === partId) continue;
    if (key === other || label === other) return true;
    if (
      other.length > partId.length
      && (key.startsWith(`${other}.`) || label.startsWith(`${other}.`)
        || key.startsWith(`${other}_`) || label.startsWith(`${other}_`))
    ) {
      return true;
    }
  }
  return false;
}

function bodiesForBarocadPart(
  doc: StudioDoc,
  allBodies: readonly BodyResult[],
  partId: string,
  allLinkIds: ReadonlySet<string>,
): BodyResult[] {
  const exact: BodyResult[] = [];
  const dotPrefixed: BodyResult[] = [];
  const underPrefixed: BodyResult[] = [];
  const dotPrefix = `${partId}.`;
  const underPrefix = `${partId}_`;
  for (const b of allBodies) {
    const label = doc.bodies?.[b.key]?.name ?? b.key;
    if (b.key === partId || label === partId) {
      exact.push(b);
    } else if (
      (b.key.startsWith(dotPrefix) || label.startsWith(dotPrefix))
      && !ownedByOtherLink(b.key, label, partId, allLinkIds)
    ) {
      dotPrefixed.push(b);
    } else if (
      (b.key.startsWith(underPrefix) || label.startsWith(underPrefix))
      && !ownedByOtherLink(b.key, label, partId, allLinkIds)
    ) {
      underPrefixed.push(b);
    }
  }
  if (exact.length > 0) return exact;
  if (dotPrefixed.length > 0) return dotPrefixed;
  return underPrefixed;
}

/**
 * Builds an export-ready robotics assembly (`tree`, `partOf`, `urdfOptions`, `mjcfOptions`)
 * directly from a compiled `.barocad` result so `exportUrdf`, `exportMjcf`, `exportUsd`,
 * `exportSdf`, and `forwardKinematics` work end-to-end with zero glue code.
 */
export function buildBarocadRobot(compiled: BarocadCompileSuccess): BarocadRobotAssembly {
  const allBodies: readonly BodyResult[] = compiled.evalResult?.ok ? compiled.evalResult.bodies : [];
  const allLinkIds = new Set<string>(compiled.parts);
  for (const m of compiled.mates) {
    allLinkIds.add(m.partA);
    allLinkIds.add(m.partB);
  }
  const bodiesByPart = new Map<string, BodyResult[]>();
  const getBodies = (part: string): BodyResult[] => {
    let list = bodiesByPart.get(part);
    if (!list) {
      list = bodiesForBarocadPart(compiled.doc, allBodies, part, allLinkIds);
      bodiesByPart.set(part, list);
    }
    return list;
  };
  const centroidOf = (part: string): readonly [number, number, number] | undefined => {
    const bs = getBodies(part);
    let volSum = 0, cx = 0, cy = 0, cz = 0;
    for (const b of bs) {
      if (b.volume !== null && b.volume > 0 && b.centroid) {
        volSum += b.volume;
        cx += b.centroid[0] * b.volume;
        cy += b.centroid[1] * b.volume;
        cz += b.centroid[2] * b.volume;
      }
    }
    return volSum > 0 ? [cx / volSum, cy / volSum, cz / volSum] : undefined;
  };

  const robot = compiled.doc.robot ?? lowerBarocadMatesToRobotSettings(compiled.mates) ?? { version: 1 as const };
  const tree = lowerBarocadMatesToJointTree(compiled.mates, robot, centroidOf);
  const partOf = (part: string): UrdfPart | null => {
    const bodies = getBodies(part);
    if (bodies.length === 0) return null;
    return {
      doc: compiled.doc,
      bodies,
      position: [0, 0, 0],
      rotation: [0, 0, 0],
    };
  };

  const urdfControls: Record<string, { readonly damping?: number }> = {};
  const mjcfControls: Record<string, { readonly damping?: number }> = {};
  for (const m of compiled.mates) {
    if (m.damping === undefined) continue;
    if (m.kind === 'cylindrical') {
      urdfControls[`${m.id}#0`] = { damping: m.damping };
      urdfControls[`${m.id}#1`] = { damping: m.damping };
      mjcfControls[`${m.id}#0`] = { damping: m.damping };
      mjcfControls[`${m.id}#1`] = { damping: m.damping };
    } else if (m.kind === 'revolute' || m.kind === 'slider') {
      urdfControls[m.id] = { damping: m.damping };
      mjcfControls[m.id] = { damping: m.damping };
    }
  }

  return {
    robot,
    tree,
    partOf,
    urdfOptions: Object.keys(urdfControls).length > 0 ? { jointControls: urdfControls } : {},
    mjcfOptions: Object.keys(mjcfControls).length > 0 ? { jointControls: mjcfControls } : {},
  };
}
