/**
 * Associative in-context assembly geometry projection with cycle-checked external references
 * and deterministic downstream rebuild propagation (#3451).
 */

export type Vec2 = readonly [number, number];
export type Vec3 = readonly [number, number, number];
export type Mat3 = readonly [Vec3, Vec3, Vec3];

export interface RigidTransform {
  readonly translation: Vec3;
  readonly rotation?: Mat3;
}

export interface SketchPlaneFrame {
  readonly origin: Vec3;
  readonly xAxis: Vec3;
  readonly yAxis: Vec3;
  readonly normal: Vec3;
}

export type SourceGeometryKind = 'edge' | 'axis' | 'point';

export interface SiblingGeometrySource {
  readonly id: string;
  readonly occurrenceId: string;
  readonly kind: SourceGeometryKind;
  readonly start: Vec3;
  readonly end?: Vec3;
}

export interface ExternalReference {
  readonly fromOccurrenceId: string;
  readonly toOccurrenceId: string;
  readonly sourceId: string;
  readonly targetSketchId: string;
}

export interface InContextReferenceGraph {
  readonly references: readonly ExternalReference[];
}

export interface ProjectedGeometry2D {
  readonly referenceId: string;
  readonly sourceId: string;
  readonly sourceOccurrenceId: string;
  readonly targetOccurrenceId: string;
  readonly targetSketchId: string;
  readonly kind: SourceGeometryKind;
  readonly start2d: Vec2;
  readonly end2d?: Vec2;
}

const IDENTITY_MAT3: Mat3 = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

function round4(n: number): number {
  const r = Math.round(n * 10000) / 10000;
  return r === 0 ? 0 : r;
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function assertFiniteVec3(v: Vec3, label: string): void {
  if (
    !Array.isArray(v) ||
    v.length !== 3 ||
    !Number.isFinite(v[0]) ||
    !Number.isFinite(v[1]) ||
    !Number.isFinite(v[2])
  ) {
    throw new RangeError(`${label} must be a finite [x, y, z] vector`);
  }
}

function matVec(m: Mat3, v: Vec3): Vec3 {
  return [
    dot(m[0], v),
    dot(m[1], v),
    dot(m[2], v),
  ];
}

function transposeMat3(m: Mat3): Mat3 {
  return [
    [m[0][0], m[1][0], m[2][0]],
    [m[0][1], m[1][1], m[2][1]],
    [m[0][2], m[1][2], m[2][2]],
  ];
}

/**
 * Transforms a local 3D point into world space using a rigid pose.
 */
export function transformPointToWorld(point: Vec3, pose: RigidTransform): Vec3 {
  assertFiniteVec3(point, 'point');
  assertFiniteVec3(pose.translation, 'pose.translation');
  const r = pose.rotation ?? IDENTITY_MAT3;
  const rotated = matVec(r, point);
  return [
    rotated[0] + pose.translation[0],
    rotated[1] + pose.translation[1],
    rotated[2] + pose.translation[2],
  ];
}

/**
 * Transforms a world-space 3D point into an occurrence's local coordinate frame.
 */
export function transformPointToLocal(worldPoint: Vec3, pose: RigidTransform): Vec3 {
  assertFiniteVec3(worldPoint, 'worldPoint');
  assertFiniteVec3(pose.translation, 'pose.translation');
  const r = pose.rotation ?? IDENTITY_MAT3;
  const shifted = sub(worldPoint, pose.translation);
  return matVec(transposeMat3(r), shifted);
}

/**
 * Projects a local 3D point onto a 2D sketch plane frame.
 */
export function projectPointOntoSketchPlane(point: Vec3, plane: SketchPlaneFrame): Vec2 {
  assertFiniteVec3(point, 'point');
  const rel = sub(point, plane.origin);
  return [round4(dot(rel, plane.xAxis)), round4(dot(rel, plane.yAxis))];
}

/**
 * Projects a sibling occurrence's B-Rep edge, axis, or point through the solved assembly poses
 * into the active part's sketch 2D plane.
 */
export function projectSiblingGeometry(
  source: SiblingGeometrySource,
  sourcePose: RigidTransform,
  targetOccurrenceId: string,
  targetSketchId: string,
  targetPose: RigidTransform,
  sketchPlane: SketchPlaneFrame,
): ProjectedGeometry2D {
  if (!source.id || !source.occurrenceId) {
    throw new RangeError('source id and occurrenceId are required');
  }
  if (!targetOccurrenceId || !targetSketchId) {
    throw new RangeError('targetOccurrenceId and targetSketchId are required');
  }
  if (source.occurrenceId === targetOccurrenceId) {
    throw new RangeError('in-context projection requires distinct source and target occurrences');
  }
  const worldStart = transformPointToWorld(source.start, sourcePose);
  const localStart = transformPointToLocal(worldStart, targetPose);
  const start2d = projectPointOntoSketchPlane(localStart, sketchPlane);

  let end2d: Vec2 | undefined;
  if (source.end !== undefined) {
    const worldEnd = transformPointToWorld(source.end, sourcePose);
    const localEnd = transformPointToLocal(worldEnd, targetPose);
    end2d = projectPointOntoSketchPlane(localEnd, sketchPlane);
  } else if (source.kind !== 'point') {
    throw new RangeError(`${source.kind} source requires an end point`);
  }

  return {
    referenceId: `${source.occurrenceId}:${source.id}->${targetOccurrenceId}:${targetSketchId}`,
    sourceId: source.id,
    sourceOccurrenceId: source.occurrenceId,
    targetOccurrenceId,
    targetSketchId,
    kind: source.kind,
    start2d,
    ...(end2d !== undefined ? { end2d } : {}),
  };
}

/**
 * Creates an empty associative in-context external reference graph.
 */
export function createReferenceGraph(): InContextReferenceGraph {
  return { references: [] };
}

function hasPath(
  adjacency: ReadonlyMap<string, readonly string[]>,
  start: string,
  goal: string,
): boolean {
  const visited = new Set<string>();
  const stack: string[] = [start];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current === goal) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    const next = adjacency.get(current) ?? [];
    for (const n of next) {
      if (!visited.has(n)) stack.push(n);
    }
  }
  return false;
}

/**
 * Adds an external reference edge after rejecting self-references and dependency cycles.
 */
export function addExternalReference(
  graph: InContextReferenceGraph,
  ref: ExternalReference,
): InContextReferenceGraph {
  if (!ref.fromOccurrenceId || !ref.toOccurrenceId) {
    throw new RangeError('fromOccurrenceId and toOccurrenceId are required');
  }
  if (ref.fromOccurrenceId === ref.toOccurrenceId) {
    throw new RangeError(`circular self-reference on occurrence ${ref.fromOccurrenceId}`);
  }
  const adjacency = new Map<string, string[]>();
  for (const existing of graph.references) {
    const list = adjacency.get(existing.fromOccurrenceId) ?? [];
    list.push(existing.toOccurrenceId);
    adjacency.set(existing.fromOccurrenceId, list);
  }
  if (hasPath(adjacency, ref.toOccurrenceId, ref.fromOccurrenceId)) {
    throw new RangeError(
      `circular dependency detected: ${ref.fromOccurrenceId} -> ${ref.toOccurrenceId}`,
    );
  }
  return {
    references: [...graph.references, ref],
  };
}

/**
 * Computes the deterministic topological list of downstream occurrences to rebuild
 * after editing `editedOccurrenceId`.
 */
export function resolveRebuildOrder(
  graph: InContextReferenceGraph,
  editedOccurrenceId: string,
): readonly string[] {
  const adjacency = new Map<string, string[]>();
  for (const ref of graph.references) {
    const list = adjacency.get(ref.fromOccurrenceId) ?? [];
    if (!list.includes(ref.toOccurrenceId)) {
      list.push(ref.toOccurrenceId);
    }
    adjacency.set(ref.fromOccurrenceId, list);
  }

  const reachable = new Set<string>();
  const stack: string[] = [...(adjacency.get(editedOccurrenceId) ?? [])];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (reachable.has(node)) continue;
    reachable.add(node);
    for (const next of adjacency.get(node) ?? []) {
      if (!reachable.has(next)) stack.push(next);
    }
  }

  const inDegree = new Map<string, number>();
  for (const node of reachable) {
    inDegree.set(node, 0);
  }
  for (const node of reachable) {
    for (const next of adjacency.get(node) ?? []) {
      if (reachable.has(next)) {
        inDegree.set(next, (inDegree.get(next) ?? 0) + 1);
      }
    }
  }

  const queue: string[] = [];
  for (const [node, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(node);
  }
  queue.sort();

  const order: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    order.push(current);
    const neighbors = [...(adjacency.get(current) ?? [])].sort();
    for (const next of neighbors) {
      if (!reachable.has(next)) continue;
      const nextDeg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) {
        queue.push(next);
        queue.sort();
      }
    }
  }
  return order;
}
