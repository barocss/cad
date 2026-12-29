// Ergonomic Parametric Assembly Builder (`createAssembly` / `Assembly`) supporting nested subassemblies,
// named part anchors, and all 6 core mechanical mates (`@barocss/cad/assembly`, M4.1).
import type { Brep } from '../brep/brep-core.js';
import type { PartAnchor3D } from '../analysis/assembly-anchors.js';
import { CadAssemblyDiagnosticCode, CadAssemblyError } from '../document/cad-assembly.js';
import type { Quat4, RigidPose3D } from '../document/assembly-mate-solver.js';
import { poseToMatrix4, rotateVecByQuat } from '../document/assembly-mate-solver.js';
import type { Point } from '../types.js';
import type {
  AssemblyLike,
  AssemblyMate,
  AssemblyMateInput,
  AssemblyMateTarget,
  AssemblyPartOptions,
  AssemblyPartRecord,
  AssemblySubassemblyOptions,
  AssemblySubassemblyRecord,
  DistanceMateInput,
  Matrix4,
  RigidTransformInput,
} from './types.js';
import { indexById, isFiniteNum } from '../core/kernel-ssot-utils.js';

const FORBIDDEN_MATE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function assertNoForbiddenMateKeys(obj: object, context: string): void {
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_MATE_KEYS.has(key)) {
      throw new CadAssemblyError(
        CadAssemblyDiagnosticCode.INPUT,
        `${context} contains forbidden property key "${key}"`,
      );
    }
  }
}

const IDENTITY_QUAT: Quat4 = Object.freeze([0, 0, 0, 1] as const);
const ZERO_POINT: Point = Object.freeze([0, 0, 0]) as Point;
const DEFAULT_STEEL_DENSITY = 7850;
const DEFAULT_ALUMINUM_DENSITY = 2700;
const DEG2RAD = Math.PI / 180;

function normalizeQuat(q: Quat4): Quat4 {
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  if (!(l > 1e-12)) return IDENTITY_QUAT;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

export function multiplyQuat(a: Quat4, b: Quat4): Quat4 {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return normalizeQuat([
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ]);
}

export function composePoses(parent: RigidPose3D, child: RigidPose3D): RigidPose3D {
  const rotPos = rotateVecByQuat(parent.rotation, child.position);
  return {
    position: [
      parent.position[0] + rotPos[0],
      parent.position[1] + rotPos[1],
      parent.position[2] + rotPos[2],
    ],
    rotation: multiplyQuat(parent.rotation, child.rotation),
  };
}

export function eulerDegToQuat(deg: Point): Quat4 {
  const hx = 0.5 * deg[0] * DEG2RAD;
  const hy = 0.5 * deg[1] * DEG2RAD;
  const hz = 0.5 * deg[2] * DEG2RAD;
  const cx = Math.cos(hx), sx = Math.sin(hx);
  const cy = Math.cos(hy), sy = Math.sin(hy);
  const cz = Math.cos(hz), sz = Math.sin(hz);
  // ZYX intrinsic / XYZ extrinsic composition matching standard CAD Rx -> Ry -> Rz
  return normalizeQuat([
    sx * cy * cz - cx * sy * sz,
    cx * sy * cz + sx * cy * sz,
    cx * cy * sz - sx * sy * cz,
    cx * cy * cz + sx * sy * sz,
  ]);
}

export function mat3ToQuat(
  m00: number, m01: number, m02: number,
  m10: number, m11: number, m12: number,
  m20: number, m21: number, m22: number,
): Quat4 {
  const tr = m00 + m11 + m22;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    return normalizeQuat([(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25 * s]);
  }
  if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    return normalizeQuat([0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]);
  }
  if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    return normalizeQuat([(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s]);
  }
  const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
  return normalizeQuat([(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s]);
}

export function quatToMat3(q: Quat4): readonly [number, number, number, number, number, number, number, number, number] {
  const [x, y, z, w] = normalizeQuat(q);
  const xx = x * x, yy = y * y, zz = z * z;
  const xy = x * y, xz = x * z, yz = y * z;
  const wx = w * x, wy = w * y, wz = w * z;
  return [
    1 - 2 * (yy + zz), 2 * (xy - wz), 2 * (xz + wy),
    2 * (xy + wz), 1 - 2 * (xx + zz), 2 * (yz - wx),
    2 * (xz - wy), 2 * (yz + wx), 1 - 2 * (xx + yy),
  ];
}

export function poseToMatrix4Tuple(pose: RigidPose3D): Matrix4 {
  const m = poseToMatrix4(pose);
  return [
    m[0], m[1], m[2], m[3],
    m[4], m[5], m[6], m[7],
    m[8], m[9], m[10], m[11],
    m[12], m[13], m[14], m[15],
  ];
}

export function normalizeRigidTransform(input?: RigidTransformInput): RigidPose3D {
  if (!input) return { position: ZERO_POINT, rotation: IDENTITY_QUAT };
  if (Array.isArray(input)) {
    if (input.length !== 16 || !input.every(Number.isFinite)) {
      throw new CadAssemblyError(
        CadAssemblyDiagnosticCode.INPUT,
        'assembly transform Matrix4 must have 16 finite numbers',
      );
    }
    return {
      position: [input[3], input[7], input[11]],
      rotation: mat3ToQuat(
        input[0], input[1], input[2],
        input[4], input[5], input[6],
        input[8], input[9], input[10],
      ),
    };
  }
  const obj = input as { readonly position?: Point; readonly rotationDeg?: Point; readonly rotation?: Quat4 };
  const position: Point = obj.position ? [obj.position[0], obj.position[1], obj.position[2]] : ZERO_POINT;
  const rotation: Quat4 = obj.rotation
    ? normalizeQuat(obj.rotation)
    : obj.rotationDeg
      ? eulerDegToQuat(obj.rotationDeg)
      : IDENTITY_QUAT;
  return { position, rotation };
}

function defaultDensityForMaterial(material: string): number {
  const lower = material.toLowerCase();
  if (lower.includes('alum') || lower.includes('6061') || lower.includes('7075')) return DEFAULT_ALUMINUM_DENSITY;
  if (lower.includes('brass') || lower.includes('bronze')) return 8500;
  if (lower.includes('titan')) return 4430;
  if (lower.includes('abs') || lower.includes('pla') || lower.includes('nylon') || lower.includes('delrin') || lower.includes('pom')) return 1200;
  return DEFAULT_STEEL_DENSITY;
}

function prefixMateTarget(prefix: string, target: AssemblyMateTarget): AssemblyMateTarget {
  return { ...target, part: `${prefix}/${target.part}` };
}

function prefixMate(prefix: string, mate: AssemblyMate): AssemblyMate {
  const id = `${prefix}/${mate.id}`;
  switch (mate.kind) {
    case 'gear':
      return {
        ...mate,
        id,
        driverMateId: mate.driverMateId ? `${prefix}/${mate.driverMateId}` : undefined,
        drivenMateId: mate.drivenMateId ? `${prefix}/${mate.drivenMateId}` : undefined,
        targetA: mate.targetA ? prefixMateTarget(prefix, mate.targetA) : undefined,
        targetB: mate.targetB ? prefixMateTarget(prefix, mate.targetB) : undefined,
      };
    case 'rack-pinion':
      return {
        ...mate,
        id,
        pinionMateId: mate.pinionMateId ? `${prefix}/${mate.pinionMateId}` : undefined,
        rackMateId: mate.rackMateId ? `${prefix}/${mate.rackMateId}` : undefined,
        targetA: mate.targetA ? prefixMateTarget(prefix, mate.targetA) : undefined,
        targetB: mate.targetB ? prefixMateTarget(prefix, mate.targetB) : undefined,
      };
    case 'belt-pulley':
      return {
        ...mate,
        id,
        driverMateId: `${prefix}/${mate.driverMateId}`,
        drivenMateId: `${prefix}/${mate.drivenMateId}`,
      };
    case 'screw':
      return {
        ...mate,
        id,
        driverMateId: mate.driverMateId ? `${prefix}/${mate.driverMateId}` : undefined,
        drivenMateId: mate.drivenMateId ? `${prefix}/${mate.drivenMateId}` : undefined,
        targetA: mate.targetA ? prefixMateTarget(prefix, mate.targetA) : undefined,
        targetB: mate.targetB ? prefixMateTarget(prefix, mate.targetB) : undefined,
      };
    case 'width':
      return {
        ...mate,
        id,
        widthTargets: [prefixMateTarget(prefix, mate.widthTargets[0]), prefixMateTarget(prefix, mate.widthTargets[1])],
        tabTargets: [prefixMateTarget(prefix, mate.tabTargets[0]), prefixMateTarget(prefix, mate.tabTargets[1])],
      };
    case 'slot':
      return {
        ...mate,
        id,
        slotTarget: prefixMateTarget(prefix, mate.slotTarget),
        followerTarget: prefixMateTarget(prefix, mate.followerTarget),
      };
    case 'path':
      return {
        ...mate,
        id,
        pathTarget: mate.pathTarget ? prefixMateTarget(prefix, mate.pathTarget) : undefined,
        followerTarget: mate.followerTarget ? prefixMateTarget(prefix, mate.followerTarget) : undefined,
        targetA: mate.targetA ? prefixMateTarget(prefix, mate.targetA) : undefined,
        targetB: mate.targetB ? prefixMateTarget(prefix, mate.targetB) : undefined,
      };
    case 'cam':
    case 'cam-follower':
      return {
        ...mate,
        id,
        camMateId: mate.camMateId ? `${prefix}/${mate.camMateId}` : undefined,
        followerMateId: mate.followerMateId ? `${prefix}/${mate.followerMateId}` : undefined,
        targetA: mate.targetA ? prefixMateTarget(prefix, mate.targetA) : undefined,
        targetB: mate.targetB ? prefixMateTarget(prefix, mate.targetB) : undefined,
      };
    default:
      return {
        ...mate,
        id,
        targetA: prefixMateTarget(prefix, mate.targetA),
        targetB: prefixMateTarget(prefix, mate.targetB),
      };
  }
}

export interface FlattenedAssemblyLeaf {
  readonly id: string;
  readonly name: string;
  readonly partNumber: string;
  readonly parentPath: string | null;
  readonly level: number;
  readonly brep: Brep;
  readonly material: string;
  readonly density: number;
  readonly initialPose: RigidPose3D;
  readonly fixed: boolean;
  readonly anchors: Readonly<Record<string, PartAnchor3D>>;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface FlattenedAssemblyGraph {
  readonly leaves: readonly FlattenedAssemblyLeaf[];
  readonly mates: readonly AssemblyMate[];
  /** Maps any subassembly path (e.g. `'fasteners'`) to its first leaf path for subassembly-level mating. */
  readonly subassemblyRepresentative: ReadonlyMap<string, string>;
  /**
   * Maps hierarchical slash-path occurrence addresses (e.g. `"Frame:1/Stop:1"`, `"FastenerKit:2/Bolt:1"`,
   * `"frame_left/stop_pin"`) to their canonical flattened leaf or subassembly representative ID (#31112).
   */
  readonly occurrenceAliases: ReadonlyMap<string, string>;
}

const AMBIGUOUS_ALIAS = '\u0000AMBIGUOUS';

function recordAlias(aliases: Map<string, string>, key: string, targetId: string): void {
  const prev = aliases.get(key);
  if (prev === undefined) aliases.set(key, targetId);
  else if (prev !== targetId) aliases.set(key, AMBIGUOUS_ALIAS);
}

function buildSegmentTokens(
  id: string,
  name: string,
  extraName: string | undefined,
  ordinalByKey: Map<string, number>,
): readonly string[] {
  const tokens = new Set<string>();
  const addKey = (k: string): void => {
    const clean = k.trim();
    if (!clean) return;
    const n = (ordinalByKey.get(clean) ?? 0) + 1;
    ordinalByKey.set(clean, n);
    tokens.add(clean);
    tokens.add(`${clean}:${n}`);
  };
  addKey(id);
  if (name.trim() && name.trim() !== id.trim()) addKey(name);
  if (extraName?.trim() && extraName.trim() !== id.trim() && extraName.trim() !== name.trim()) {
    addKey(extraName);
  }
  return Array.from(tokens);
}

/**
 * Resolve a canonical leaf ID, subassembly ID, or hierarchical slash-path occurrence address
 * (e.g. `"Frame:1/Stop:1"`, `"FastenerKit:2/M6 Socket Cap Screw:1"`) to a canonical flattened leaf ID (#31112).
 */
export function resolveAssemblyOccurrenceId(
  selector: string,
  graph: Pick<FlattenedAssemblyGraph, 'leaves' | 'subassemblyRepresentative' | 'occurrenceAliases'>,
): string | undefined {
  const clean = selector.trim();
  if (!clean) return undefined;
  for (const leaf of graph.leaves) {
    if (leaf.id === clean) return leaf.id;
  }
  const rep = graph.subassemblyRepresentative.get(clean);
  if (rep) return rep;
  const hit = graph.occurrenceAliases.get(clean);
  if (hit && hit !== AMBIGUOUS_ALIAS) return hit;
  return undefined;
}

const DEFAULT_MAX_FLATTEN_DEPTH = 64;
const DEFAULT_MAX_FLATTENED_LEAVES = 50_000;

export interface FlattenAssemblyOptions {
  /** Maximum subassembly nesting depth (default `64`, guards runaway hierarchies #4461). */
  readonly maxDepth?: number;
  /** Maximum expanded leaf parts across shared subassembly DAGs (default `100_000`, guards exponential OOM #4461). */
  readonly maxFlattenedLeaves?: number;
}

/** Flatten a hierarchical `AssemblyLike` tree into scoped leaf parts + scoped mates (preserving rigid subassembly clusters). */
export function flattenAssembly(root: AssemblyLike, options: FlattenAssemblyOptions = {}): FlattenedAssemblyGraph {
  const maxDepth =
    isFiniteNum(options.maxDepth) && options.maxDepth > 0
      ? Math.floor(options.maxDepth)
      : DEFAULT_MAX_FLATTEN_DEPTH;
  const maxFlattenedLeaves =
    isFiniteNum(options.maxFlattenedLeaves) && options.maxFlattenedLeaves > 0
      ? Math.floor(options.maxFlattenedLeaves)
      : DEFAULT_MAX_FLATTENED_LEAVES;
  const maxNodeVisits = Math.max(maxFlattenedLeaves * 4, 200_000);
  const maxAliasEntries = Math.max(maxFlattenedLeaves * 8, 400_000);
  // O(|V|+|E|) memoized pre-flight depth & leaf-count guard stops exponential shared DAGs in <1ms (#4461).
  const memoCount = new Map<AssemblyLike, { readonly leaves: number; readonly depth: number }>();
  const activeCount = new Set<AssemblyLike>();
  const countTree = (asm: AssemblyLike): { readonly leaves: number; readonly depth: number } => {
    if (activeCount.has(asm)) {
      throw new CadAssemblyError(CadAssemblyDiagnosticCode.HIERARCHY, `cyclic subassembly reference at "${asm.name}"`);
    }
    const cached = memoCount.get(asm);
    if (cached) return cached;
    activeCount.add(asm);
    let totalLeaves = asm.parts.length;
    if (totalLeaves > maxFlattenedLeaves) {
      throw new CadAssemblyError(
        CadAssemblyDiagnosticCode.HIERARCHY,
        `assembly flattening exceeded maxFlattenedLeaves (${maxFlattenedLeaves})`,
      );
    }
    let maxSubDepth = 0;
    for (const sub of asm.subassemblies) {
      const subInfo = countTree(sub.assembly);
      const nextDepth = subInfo.depth + 1;
      if (nextDepth > maxDepth) {
        throw new CadAssemblyError(
          CadAssemblyDiagnosticCode.HIERARCHY,
          `assembly nesting depth exceeded maxDepth (${maxDepth}) at "${sub.id}"`,
        );
      }
      if (nextDepth > maxSubDepth) maxSubDepth = nextDepth;
      totalLeaves += subInfo.leaves;
      if (totalLeaves > maxFlattenedLeaves) {
        throw new CadAssemblyError(
          CadAssemblyDiagnosticCode.HIERARCHY,
          `assembly flattening exceeded maxFlattenedLeaves (${maxFlattenedLeaves})`,
        );
      }
    }
    activeCount.delete(asm);
    const info = { leaves: totalLeaves, depth: maxSubDepth };
    memoCount.set(asm, info);
    return info;
  };
  countTree(root);
  let visitedNodes = 0;

  const leaves: FlattenedAssemblyLeaf[] = [];
  const leafById = new Map<string, FlattenedAssemblyLeaf>();
  const mates: AssemblyMate[] = [];
  const subassemblyRepresentative = new Map<string, string>();
  const rawAliases = new Map<string, string>();
  const seenLeafIds = new Set<string>();
  const subassemblyLocalFixed = new Map<string, string[]>();
  const subassemblyHasInternalMates = new Map<string, boolean>();
  const subassemblyParentFixed = new Map<string, boolean>();
  const rawLeafFixed = new Map<string, boolean>();

  const visit = (
    asm: AssemblyLike,
    prefix: string | null,
    parentAliasPrefixes: readonly string[],
    parentPose: RigidPose3D,
    parentFixed: boolean,
    level: number,
  ): readonly string[] => {
    if (level > maxDepth) {
      throw new CadAssemblyError(
        CadAssemblyDiagnosticCode.HIERARCHY,
        `assembly nesting depth exceeded maxDepth (${maxDepth}) at "${prefix ?? root.name}"`,
      );
    }
    if (++visitedNodes > maxNodeVisits) {
      throw new CadAssemblyError(
        CadAssemblyDiagnosticCode.HIERARCHY,
        `assembly DAG expansion exceeded visit budget (${maxNodeVisits})`,
      );
    }
    const myLeaves: string[] = [];
    const ordinalByKey = new Map<string, number>();

    // If a subassembly has internal mates (or nested mated subassemblies), mounting it with `fixed: true`
    // grounds its local fixed frame without freezing its internal `fixed: false` moving parts/subassemblies (#4395).
    const hasInternalMatesDeep = (node: AssemblyLike): boolean =>
      node.mates.length > 0 || node.subassemblies.some(s => hasInternalMatesDeep(s.assembly));
    const hasMechanism = hasInternalMatesDeep(asm);
    const hasLocalFixedPart = asm.parts.some(p => p.fixed);
    const groundFirstDirectPart = parentFixed && hasMechanism && !hasLocalFixedPart && asm.parts.length > 0;

    for (let pi = 0; pi < asm.parts.length; pi++) {
      const part = asm.parts[pi];
      if (leaves.length >= maxFlattenedLeaves) {
        throw new CadAssemblyError(
          CadAssemblyDiagnosticCode.HIERARCHY,
          `assembly flattening exceeded maxFlattenedLeaves (${maxFlattenedLeaves})`,
        );
      }
      const fullId = prefix ? `${prefix}/${part.id}` : part.id;
      if (seenLeafIds.has(fullId)) {
        throw new CadAssemblyError(CadAssemblyDiagnosticCode.IDENTITY, `duplicate flattened part id "${fullId}"`);
      }
      seenLeafIds.add(fullId);
      const segTokens = buildSegmentTokens(part.id, part.name, undefined, ordinalByKey);
      if (rawAliases.size < maxAliasEntries) {
        for (const pfx of parentAliasPrefixes) {
          for (const tok of segTokens) {
            recordAlias(rawAliases, pfx ? `${pfx}/${tok}` : tok, fullId);
          }
        }
      }
      const worldInitial = composePoses(parentPose, part.initialPose);
      const leafFixed = hasMechanism
        ? (part.fixed || (groundFirstDirectPart && pi === 0))
        : (parentFixed || part.fixed);
      rawLeafFixed.set(fullId, part.fixed);
      const leafEntry: FlattenedAssemblyLeaf = {
        id: fullId,
        name: part.name,
        partNumber: part.partNumber,
        parentPath: prefix,
        level,
        brep: part.brep,
        material: part.material,
        density: part.density,
        initialPose: worldInitial,
        fixed: leafFixed,
        anchors: part.anchors,
        metadata: part.metadata,
      };
      leaves.push(leafEntry);
      leafById.set(fullId, leafEntry);
      myLeaves.push(fullId);
    }

    for (const sub of asm.subassemblies) {
      const subPath = prefix ? `${prefix}/${sub.id}` : sub.id;
      const subTokens = buildSegmentTokens(sub.id, sub.name, sub.assembly.name, ordinalByKey);
      const subPrefixes: string[] = [subPath];
      const subPrefixSeen = new Set<string>(subPrefixes);
      outerAlias: for (const pfx of parentAliasPrefixes) {
        for (const tok of subTokens) {
          const cand = pfx ? `${pfx}/${tok}` : tok;
          if (!subPrefixSeen.has(cand)) {
            subPrefixSeen.add(cand);
            subPrefixes.push(cand);
            if (subPrefixes.length >= 8) break outerAlias;
          }
        }
      }
      const subPose = composePoses(parentPose, sub.initialPose);
      const childParentFixed = hasMechanism ? sub.fixed : (parentFixed || sub.fixed);
      const subLeaves = visit(sub.assembly, subPath, subPrefixes, subPose, childParentFixed, level + 1);
      if (subLeaves.length > 0) {
        subassemblyRepresentative.set(subPath, subLeaves[0]);
        if (rawAliases.size < maxAliasEntries) {
          for (const sp of subPrefixes) {
            recordAlias(rawAliases, sp, subLeaves[0]);
          }
        }
        for (const sl of subLeaves) myLeaves.push(sl);
      }
    }

    for (const m of asm.mates) {
      mates.push(prefix ? prefixMate(prefix, m) : m);
    }

    if (prefix) {
      subassemblyHasInternalMates.set(prefix, hasMechanism);
      subassemblyParentFixed.set(prefix, parentFixed);
      const localFixedIds = asm.parts
        .filter(part => part.fixed)
        .map(part => `${prefix}/${part.id}`);
      if (localFixedIds.length > 0) subassemblyLocalFixed.set(prefix, localFixedIds);
    }

    // If a non-root subassembly has multiple leaves and NO internal mates of its own, bind its children
    // rigidly relative to its first leaf so moving the subassembly as one unit preserves internal layout.
    if (prefix && !hasMechanism && myLeaves.length > 1) {
      const anchorLeafId = myLeaves[0];
      const anchorLeaf = leafById.get(anchorLeafId)!;
      const invAnchorRot: Quat4 = [-anchorLeaf.initialPose.rotation[0], -anchorLeaf.initialPose.rotation[1], -anchorLeaf.initialPose.rotation[2], anchorLeaf.initialPose.rotation[3]];
      for (let i = 1; i < myLeaves.length; i++) {
        const childLeaf = leafById.get(myLeaves[i])!;
        const dp: Point = [
          childLeaf.initialPose.position[0] - anchorLeaf.initialPose.position[0],
          childLeaf.initialPose.position[1] - anchorLeaf.initialPose.position[1],
          childLeaf.initialPose.position[2] - anchorLeaf.initialPose.position[2],
        ];
        const relPos = rotateVecByQuat(invAnchorRot, dp);
        const relRot = multiplyQuat(invAnchorRot, childLeaf.initialPose.rotation);
        const relZ = rotateVecByQuat(relRot, [0, 0, 1]);
        const relX = rotateVecByQuat(relRot, [1, 0, 0]);
        mates.push({
          id: `${prefix}/__rigid_${i}`,
          kind: 'rigid',
          orientation: 'aligned',
          targetA: { part: anchorLeafId, origin: relPos, axis: relZ, xAxis: relX },
          targetB: { part: childLeaf.id, origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
        });
      }
    }

    return myLeaves;
  };

  visit(root, null, [''], { position: ZERO_POINT, rotation: IDENTITY_QUAT }, false, 0);

  // Scope subassembly-local `fixed: true` parts (#4319 & #4388):
  // If a non-fixed subassembly is constrained by an ancestor-level cross-boundary mate (connecting a leaf
  // inside it to a leaf outside it), its internal `fixed: true` parts must NOT be world-grounded (so the
  // parent mate can move the subassembly as a rigid unit while keeping multiple locally-fixed parts locked
  // together). Conversely, if NO cross-boundary mate touches that subassembly (e.g. a stationary root-frame
  // subassembly whose inner base part is marked `fixed: true`), preserve world-grounding so it stays anchored.
  const resolveRefToLeaf = (ref: string): string => {
    const rep = subassemblyRepresentative.get(ref);
    return rep ?? ref;
  };
  const isInSub = (leafId: string, subPath: string): boolean =>
    leafId === subPath || leafId.startsWith(`${subPath}/`);
  const externallyMatedSubs = new Set<string>();
  for (const [subPath, isParentFixed] of subassemblyParentFixed) {
    if (isParentFixed) continue;
    for (const m of mates) {
      if (m.id.includes('/__rigid_') || m.id.includes('/__local_fixed_')) continue;
      if (!('targetA' in m) || !m.targetA || !('targetB' in m) || !m.targetB) continue;
      const a = resolveRefToLeaf(m.targetA.part);
      const b = resolveRefToLeaf(m.targetB.part);
      const aIn = isInSub(a, subPath);
      const bIn = isInSub(b, subPath);
      if (aIn !== bIn) {
        externallyMatedSubs.add(subPath);
        break;
      }
    }
  }
  if (externallyMatedSubs.size > 0) {
    const leafById = indexById(leaves);
    for (let i = 0; i < leaves.length; i++) {
      const leaf = leaves[i];
      if (!leaf.parentPath) continue;
      if (subassemblyParentFixed.get(leaf.parentPath)) continue;
      // Check if this leaf's subassembly (or any ancestor subassembly) is externally mated.
      let sub: string | null = leaf.parentPath;
      let demote = false;
      while (sub) {
        if (externallyMatedSubs.has(sub)) { demote = true; break; }
        const slash = sub.lastIndexOf('/');
        sub = slash >= 0 ? sub.slice(0, slash) : null;
      }
      if (demote && rawLeafFixed.get(leaf.id)) {
        leaves[i] = { ...leaf, fixed: false };
      }
    }
    for (const subPath of externallyMatedSubs) {
      const localFixedIds = subassemblyLocalFixed.get(subPath);
      if (subassemblyHasInternalMates.get(subPath) && localFixedIds && localFixedIds.length > 1) {
        const anchorLeafId = localFixedIds[0];
        const anchorLeaf = leafById.get(anchorLeafId)!;
        const invAnchorRot: Quat4 = [-anchorLeaf.initialPose.rotation[0], -anchorLeaf.initialPose.rotation[1], -anchorLeaf.initialPose.rotation[2], anchorLeaf.initialPose.rotation[3]];
        for (let i = 1; i < localFixedIds.length; i++) {
          const childLeaf = leafById.get(localFixedIds[i])!;
          const dp: Point = [
            childLeaf.initialPose.position[0] - anchorLeaf.initialPose.position[0],
            childLeaf.initialPose.position[1] - anchorLeaf.initialPose.position[1],
            childLeaf.initialPose.position[2] - anchorLeaf.initialPose.position[2],
          ];
          const relPos = rotateVecByQuat(invAnchorRot, dp);
          const relRot = multiplyQuat(invAnchorRot, childLeaf.initialPose.rotation);
          const relZ = rotateVecByQuat(relRot, [0, 0, 1]);
          const relX = rotateVecByQuat(relRot, [1, 0, 0]);
          mates.push({
            id: `${subPath}/__local_fixed_${i}`,
            kind: 'rigid',
            orientation: 'aligned',
            targetA: { part: anchorLeafId, origin: relPos, axis: relZ, xAxis: relX },
            targetB: { part: childLeaf.id, origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
          });
        }
      }
    }
  }
  const occurrenceAliases = new Map<string, string>();
  for (const [k, v] of rawAliases) {
    if (v !== AMBIGUOUS_ALIAS) occurrenceAliases.set(k, v);
  }
  return { leaves, mates, subassemblyRepresentative, occurrenceAliases };
}

/**
 * Fluent parametric CAD assembly builder supporting multi-level subassemblies, named anchors,
 * material/BOM metadata, and all 6 core mechanical mate types.
 */
export class Assembly implements AssemblyLike {
  readonly name: string;
  private readonly _parts: AssemblyPartRecord[] = [];
  private readonly _subassemblies: AssemblySubassemblyRecord[] = [];
  private readonly _mates: AssemblyMate[] = [];
  private readonly _childIds = new Set<string>();
  private readonly _mateIds = new Set<string>();

  constructor(name = 'Assembly') {
    this.name = name.trim() || 'Assembly';
  }

  get parts(): readonly AssemblyPartRecord[] {
    return this._parts;
  }

  get subassemblies(): readonly AssemblySubassemblyRecord[] {
    return this._subassemblies;
  }

  get mates(): readonly AssemblyMate[] {
    return this._mates;
  }

  /** Add a B-Rep part instance to this assembly. */
  addPart(id: string, brep: Brep, options: AssemblyPartOptions = {}): this {
    const cleanId = id.trim();
    if (!cleanId || cleanId.includes('/')) {
      throw new CadAssemblyError(CadAssemblyDiagnosticCode.IDENTITY, `invalid part id "${id}" (must be non-empty without "/")`);
    }
    if (this._childIds.has(cleanId)) {
      throw new CadAssemblyError(CadAssemblyDiagnosticCode.IDENTITY, `duplicate part/subassembly id "${cleanId}" in "${this.name}"`);
    }
    const anchors: Record<string, PartAnchor3D> = {};
    for (const a of options.anchors ?? []) {
      anchors[a.name] = a;
    }
    const material = options.material?.trim() || 'Steel';
    const density = options.density ?? defaultDensityForMaterial(material);
    if (!(Number.isFinite(density) && density > 0)) {
      throw new CadAssemblyError(CadAssemblyDiagnosticCode.INPUT, `part "${cleanId}" density must be a positive number`);
    }
    this._childIds.add(cleanId);
    this._parts.push({
      id: cleanId,
      name: options.name?.trim() || cleanId,
      partNumber: options.partNumber?.trim() || options.name?.trim() || cleanId,
      brep,
      material,
      density,
      initialPose: normalizeRigidTransform(options.transform),
      fixed: options.fixed === true,
      anchors,
      metadata: options.metadata ? { ...options.metadata } : {},
    });
    return this;
  }

  /** Attach a named 3D anchor to an existing direct child part of this assembly. */
  addAnchor(partId: string, anchor: PartAnchor3D): this {
    const idx = this._parts.findIndex(p => p.id === partId);
    if (idx < 0) {
      throw new CadAssemblyError(CadAssemblyDiagnosticCode.REFERENCE, `part "${partId}" not found in "${this.name}"`);
    }
    const prev = this._parts[idx];
    this._parts[idx] = {
      ...prev,
      anchors: { ...prev.anchors, [anchor.name]: anchor },
    };
    return this;
  }

  /** Nest a child `Assembly` as a reusable subassembly occurrence. */
  addSubassembly(id: string, child: AssemblyLike, options: AssemblySubassemblyOptions = {}): this {
    const cleanId = id.trim();
    if (!cleanId || cleanId.includes('/')) {
      throw new CadAssemblyError(CadAssemblyDiagnosticCode.IDENTITY, `invalid subassembly id "${id}" (must be non-empty without "/")`);
    }
    if (this._childIds.has(cleanId)) {
      throw new CadAssemblyError(CadAssemblyDiagnosticCode.IDENTITY, `duplicate part/subassembly id "${cleanId}" in "${this.name}"`);
    }
    if (child === this) {
      throw new CadAssemblyError(CadAssemblyDiagnosticCode.HIERARCHY, `subassembly "${cleanId}" cannot reference itself`);
    }
    this._childIds.add(cleanId);
    this._subassemblies.push({
      id: cleanId,
      name: options.name?.trim() || child.name || cleanId,
      partNumber: options.partNumber?.trim() || options.name?.trim() || child.name || cleanId,
      assembly: child,
      initialPose: normalizeRigidTransform(options.transform),
      fixed: options.fixed === true,
      metadata: options.metadata ? { ...options.metadata } : {},
    });
    return this;
  }

  /** Add a mechanical mate constraint (`rigid`, `coincident`, `concentric`, `distance`, `revolute`, `slider`, ...). */
  addMate(mate: AssemblyMateInput): this {
    if (!mate || typeof mate !== 'object' || Array.isArray(mate)) {
      throw new CadAssemblyError(CadAssemblyDiagnosticCode.INPUT, 'mate must be an object');
    }
    assertNoForbiddenMateKeys(mate, 'mate');
    const cleanId = typeof mate.id === 'string' ? mate.id.trim() : '';
    if (!cleanId) {
      throw new CadAssemblyError(CadAssemblyDiagnosticCode.IDENTITY, 'mate id must be non-empty');
    }
    if (this._mateIds.has(cleanId)) {
      throw new CadAssemblyError(CadAssemblyDiagnosticCode.IDENTITY, `duplicate mate id "${cleanId}" in "${this.name}"`);
    }
    let normalized: AssemblyMate;
    if (mate.kind === 'distance') {
      const m = mate as DistanceMateInput & { readonly distance?: number; readonly distanceMm?: number };
      const hasMm = m.distanceMm !== undefined;
      const hasAlias = m.distance !== undefined;
      if (hasMm && hasAlias) {
        if (
          typeof m.distanceMm !== 'number'
          || typeof m.distance !== 'number'
          || !Number.isFinite(m.distanceMm)
          || !Number.isFinite(m.distance)
          || Math.abs(m.distanceMm - m.distance) > 1e-12
        ) {
          throw new CadAssemblyError(
            CadAssemblyDiagnosticCode.INPUT,
            `distance mate "${cleanId}" received conflicting distanceMm (${String(m.distanceMm)}) and distance (${String(m.distance)})`,
          );
        }
      }
      const resolvedDist = m.distanceMm ?? m.distance;
      if (typeof resolvedDist !== 'number' || !Number.isFinite(resolvedDist)) {
        throw new CadAssemblyError(
          CadAssemblyDiagnosticCode.INPUT,
          `distance mate "${cleanId}" requires a finite distanceMm (or distance) value in mm (got ${String(resolvedDist)})`,
        );
      }
      const rest = { ...m };
      delete (rest as { distance?: number }).distance;
      normalized = { ...rest, id: cleanId, distanceMm: resolvedDist };
    } else {
      normalized = { ...mate, id: cleanId };
    }
    this._mateIds.add(cleanId);
    this._mates.push(normalized);
    return this;
  }

  getPart(id: string): AssemblyPartRecord | undefined {
    return this._parts.find(p => p.id === id);
  }

  getSubassembly(id: string): AssemblySubassemblyRecord | undefined {
    return this._subassemblies.find(s => s.id === id);
  }

  /**
   * Toggle a mounted subassembly's `fixed` state in-place (#4415).
   * Internal `fixed: false` children remain drivable when the subassembly contains mechanism mates (#4395).
   */
  setSubassemblyFixed(id: string, fixed: boolean): this {
    const idx = this._subassemblies.findIndex(s => s.id === id);
    if (idx < 0) {
      throw new CadAssemblyError(CadAssemblyDiagnosticCode.HIERARCHY, `unknown subassembly "${id}" in "${this.name}"`);
    }
    this._subassemblies[idx] = { ...this._subassemblies[idx], fixed: fixed === true };
    return this;
  }

  /**
   * Replace an existing part's B-Rep (and optional metadata/anchors) while preserving all mates
   * targeting that component ID (#4415). Returns the preserved mate IDs and any anchor references
   * missing on the replacement part.
   */
  replaceComponent(
    id: string,
    newBrep: Brep,
    options: Omit<AssemblyPartOptions, 'transform'> = {},
  ): { readonly preservedMateIds: readonly string[]; readonly missingAnchors: readonly string[] } {
    const idx = this._parts.findIndex(p => p.id === id);
    if (idx < 0) {
      throw new CadAssemblyError(CadAssemblyDiagnosticCode.IDENTITY, `unknown part "${id}" in "${this.name}"`);
    }
    const prev = this._parts[idx];
    const nextAnchors: Record<string, PartAnchor3D> = options.anchors
      ? Object.fromEntries(options.anchors.map(a => [a.name, a]))
      : { ...prev.anchors };

    this._parts[idx] = {
      ...prev,
      brep: newBrep,
      name: options.name?.trim() || prev.name,
      partNumber: options.partNumber?.trim() || prev.partNumber,
      material: options.material?.trim() || prev.material,
      density: options.density ?? prev.density,
      fixed: options.fixed ?? prev.fixed,
      anchors: nextAnchors,
      metadata: options.metadata ? { ...prev.metadata, ...options.metadata } : prev.metadata,
    };

    const preservedMateIds: string[] = [];
    const missingAnchors = new Set<string>();
    const inspectTarget = (t: unknown): boolean => {
      if (!t || typeof t !== 'object' || !('part' in t)) return false;
      const obj = t as { part?: unknown; anchor?: unknown };
      if (obj.part !== id) return false;
      if (typeof obj.anchor === 'string' && !(obj.anchor in nextAnchors)) {
        missingAnchors.add(obj.anchor);
      }
      return true;
    };
    for (const m of this._mates) {
      const hitA = 'targetA' in m && inspectTarget(m.targetA);
      const hitB = 'targetB' in m && inspectTarget(m.targetB);
      const hitC = 'centerTarget' in m && inspectTarget((m as { centerTarget: unknown }).centerTarget);
      const hitSlot = 'slotTarget' in m && (inspectTarget(m.slotTarget) || inspectTarget(m.followerTarget));
      const hitPath = 'pathTarget' in m && (inspectTarget(m.pathTarget) || inspectTarget(m.followerTarget));
      const hitWidth =
        'widthTargets' in m &&
        (inspectTarget(m.widthTargets[0]) ||
          inspectTarget(m.widthTargets[1]) ||
          inspectTarget(m.tabTargets[0]) ||
          inspectTarget(m.tabTargets[1]));
      if (hitA || hitB || hitC || hitSlot || hitPath || hitWidth) preservedMateIds.push(m.id);
    }
    return {
      preservedMateIds,
      missingAnchors: Array.from(missingAnchors),
    };
  }

  /** Flatten this assembly hierarchy into scoped leaf parts and mates. */
  flatten(): FlattenedAssemblyGraph {
    return flattenAssembly(this);
  }
}

/** Create a new empty parametric `Assembly` builder. */
export function createAssembly(name = 'Assembly'): Assembly {
  return new Assembly(name);
}
