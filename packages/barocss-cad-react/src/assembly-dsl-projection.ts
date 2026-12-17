import type {
  AssemblyDslSpec,
  AssemblyInstanceSpec,
  AssemblyVec3,
} from './assembly-dsl.js';

export type PublishedElementKind = 'instance-origin' | 'connector';

export interface PublishedElementSnapshot {
  readonly id: string;
  readonly sourceInstanceId: string;
  readonly kind: PublishedElementKind;
  readonly worldOrigin: AssemblyVec3;
  readonly worldNormal: AssemblyVec3;
  readonly label?: string;
  readonly revision: number;
}

export interface InContextProjectionRef {
  readonly id: string;
  readonly targetInstanceId: string;
  readonly sourceElementId: string;
  readonly offset?: AssemblyVec3;
  readonly revision: number;
}

export type ProjectionUpdateStatus = 'unchanged' | 'updated' | 'stale' | 'missing';

export interface ProjectionUpdateEntry {
  readonly refId: string;
  readonly sourceElementId: string;
  readonly targetInstanceId: string;
  readonly status: ProjectionUpdateStatus;
  readonly previousRevision: number;
  readonly currentRevision: number;
  readonly worldOrigin: AssemblyVec3 | null;
  readonly worldNormal: AssemblyVec3 | null;
}

export interface ProjectionUpdateReport {
  readonly revision: number;
  readonly entries: readonly ProjectionUpdateEntry[];
  readonly updatedCount: number;
  readonly unchangedCount: number;
  readonly staleCount: number;
  readonly missingCount: number;
  readonly hasDrift: boolean;
}

const DEFAULT_TOLERANCE = 1e-6;
const DEG_TO_RAD = Math.PI / 180;
const UNIT_Z: AssemblyVec3 = [0, 0, 1];

interface Mat3 {
  readonly rows: readonly [AssemblyVec3, AssemblyVec3, AssemblyVec3];
}

interface WorldPose {
  readonly position: AssemblyVec3;
  readonly rotation: Mat3;
}

const IDENTITY_MAT3: Mat3 = {
  rows: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
};

function isFiniteVec3(v: unknown): v is AssemblyVec3 {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    Number.isFinite(v[0]) &&
    Number.isFinite(v[1]) &&
    Number.isFinite(v[2])
  );
}

function assertValidRevision(revision: number, label: string): void {
  if (!Number.isInteger(revision) || revision < 0) {
    throw new Error(`${label} must be a non-negative integer`);
  }
}

function eulerDegToMat3(rotationDeg: AssemblyVec3): Mat3 {
  const rx = rotationDeg[0] * DEG_TO_RAD;
  const ry = rotationDeg[1] * DEG_TO_RAD;
  const rz = rotationDeg[2] * DEG_TO_RAD;

  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);

  return {
    rows: [
      [cy * cz, cz * sx * sy - cx * sz, cx * cz * sy + sx * sz],
      [cy * sz, cx * cz + sx * sy * sz, cx * sy * sz - cz * sx],
      [-sy, cy * sx, cx * cy],
    ],
  };
}

function mulMat3(a: Mat3, b: Mat3): Mat3 {
  const out: [number, number, number][] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r][c] =
        a.rows[r][0] * b.rows[0][c] +
        a.rows[r][1] * b.rows[1][c] +
        a.rows[r][2] * b.rows[2][c];
    }
  }
  return {
    rows: [
      [out[0][0], out[0][1], out[0][2]],
      [out[1][0], out[1][1], out[1][2]],
      [out[2][0], out[2][1], out[2][2]],
    ],
  };
}

function applyMat3(m: Mat3, v: AssemblyVec3): AssemblyVec3 {
  return [
    m.rows[0][0] * v[0] + m.rows[0][1] * v[1] + m.rows[0][2] * v[2],
    m.rows[1][0] * v[0] + m.rows[1][1] * v[1] + m.rows[1][2] * v[2],
    m.rows[2][0] * v[0] + m.rows[2][1] * v[1] + m.rows[2][2] * v[2],
  ];
}

function addVec3(a: AssemblyVec3, b: AssemblyVec3): AssemblyVec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function normalizeVec3(v: AssemblyVec3): AssemblyVec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len <= DEFAULT_TOLERANCE || !Number.isFinite(len)) {
    return UNIT_Z;
  }
  return [v[0] / len, v[1] / len, v[2] / len];
}

function vec3DiffExceeds(a: AssemblyVec3, b: AssemblyVec3, tol: number): boolean {
  return (
    Math.abs(a[0] - b[0]) > tol ||
    Math.abs(a[1] - b[1]) > tol ||
    Math.abs(a[2] - b[2]) > tol
  );
}

function resolveWorldPose(
  inst: AssemblyInstanceSpec,
  byId: Map<string, AssemblyInstanceSpec>,
  cache: Map<string, WorldPose>,
  visiting: Set<string>,
): WorldPose {
  const cached = cache.get(inst.id);
  if (cached) {
    return cached;
  }
  if (visiting.has(inst.id)) {
    throw new Error(`Cycle detected in instance hierarchy at "${inst.id}"`);
  }
  visiting.add(inst.id);

  const localPos: AssemblyVec3 = inst.transform?.position ?? [0, 0, 0];
  const localRotDeg: AssemblyVec3 = inst.transform?.rotationDeg ?? [0, 0, 0];
  if (!isFiniteVec3(localPos) || !isFiniteVec3(localRotDeg)) {
    throw new Error(`Instance "${inst.id}" transform must contain finite vec3 values`);
  }
  const localRot = eulerDegToMat3(localRotDeg);

  let worldPose: WorldPose;
  if (inst.parentId !== undefined) {
    const parent = byId.get(inst.parentId);
    if (!parent) {
      throw new Error(`Instance "${inst.id}" references unknown parent "${inst.parentId}"`);
    }
    const parentPose = resolveWorldPose(parent, byId, cache, visiting);
    worldPose = {
      position: addVec3(parentPose.position, applyMat3(parentPose.rotation, localPos)),
      rotation: mulMat3(parentPose.rotation, localRot),
    };
  } else {
    worldPose = {
      position: localPos,
      rotation: localRot,
    };
  }

  visiting.delete(inst.id);
  cache.set(inst.id, worldPose);
  return worldPose;
}

function isInstanceActive(
  inst: AssemblyInstanceSpec,
  byId: Map<string, AssemblyInstanceSpec>,
): boolean {
  let current: AssemblyInstanceSpec | undefined = inst;
  const seen = new Set<string>();
  while (current) {
    if (seen.has(current.id)) {
      throw new Error(`Cycle detected in instance hierarchy at "${current.id}"`);
    }
    seen.add(current.id);
    if (current.suppressed) {
      return false;
    }
    current = current.parentId !== undefined ? byId.get(current.parentId) : undefined;
  }
  return true;
}

export function capturePublishedElements(
  spec: AssemblyDslSpec,
  revision: number = 1,
): readonly PublishedElementSnapshot[] {
  if (!spec || typeof spec !== 'object' || spec.version !== 1) {
    throw new Error('capturePublishedElements requires a version 1 AssemblyDslSpec');
  }
  assertValidRevision(revision, 'revision');

  const byId = new Map<string, AssemblyInstanceSpec>();
  for (const inst of spec.instances) {
    if (byId.has(inst.id)) {
      throw new Error(`Duplicate instance id: "${inst.id}"`);
    }
    byId.set(inst.id, inst);
  }

  const poseCache = new Map<string, WorldPose>();
  const visiting = new Set<string>();
  const activeIds = new Set<string>();
  const snapshots: PublishedElementSnapshot[] = [];

  for (const inst of spec.instances) {
    if (!isInstanceActive(inst, byId)) {
      continue;
    }
    activeIds.add(inst.id);
    const pose = resolveWorldPose(inst, byId, poseCache, visiting);
    snapshots.push({
      id: `instance:${inst.id}`,
      sourceInstanceId: inst.id,
      kind: 'instance-origin',
      worldOrigin: pose.position,
      worldNormal: normalizeVec3(applyMat3(pose.rotation, UNIT_Z)),
      ...(inst.name !== undefined ? { label: inst.name } : {}),
      revision,
    });
  }

  const seenConnectors = new Set<string>();
  for (const conn of spec.connectors) {
    if (seenConnectors.has(conn.id)) {
      throw new Error(`Duplicate connector id: "${conn.id}"`);
    }
    seenConnectors.add(conn.id);
    if (!activeIds.has(conn.instanceId)) {
      continue;
    }
    if (!isFiniteVec3(conn.origin) || !isFiniteVec3(conn.normal)) {
      throw new Error(`Connector "${conn.id}" origin and normal must be finite vec3 values`);
    }
    const pose = poseCache.get(conn.instanceId) ?? { position: [0, 0, 0], rotation: IDENTITY_MAT3 };
    snapshots.push({
      id: `connector:${conn.id}`,
      sourceInstanceId: conn.instanceId,
      kind: 'connector',
      worldOrigin: addVec3(pose.position, applyMat3(pose.rotation, conn.origin)),
      worldNormal: normalizeVec3(applyMat3(pose.rotation, conn.normal)),
      ...(conn.label !== undefined ? { label: conn.label } : {}),
      revision,
    });
  }

  snapshots.sort((a, b) => a.id.localeCompare(b.id));
  return snapshots;
}

export function updateInContextProjections(
  refs: readonly InContextProjectionRef[],
  previous: readonly PublishedElementSnapshot[],
  next: readonly PublishedElementSnapshot[],
  nextRevision: number,
  tolerance: number = DEFAULT_TOLERANCE,
): ProjectionUpdateReport {
  assertValidRevision(nextRevision, 'nextRevision');
  if (!Number.isFinite(tolerance) || tolerance < 0) {
    throw new Error('tolerance must be a non-negative finite number');
  }

  const prevById = new Map<string, PublishedElementSnapshot>();
  for (const snap of previous) {
    prevById.set(snap.id, snap);
  }
  const nextById = new Map<string, PublishedElementSnapshot>();
  for (const snap of next) {
    nextById.set(snap.id, snap);
  }

  const seenRefs = new Set<string>();
  const entries: ProjectionUpdateEntry[] = [];
  let updatedCount = 0;
  let unchangedCount = 0;
  let staleCount = 0;
  let missingCount = 0;

  for (const ref of refs) {
    if (seenRefs.has(ref.id)) {
      throw new Error(`Duplicate projection ref id: "${ref.id}"`);
    }
    seenRefs.add(ref.id);
    assertValidRevision(ref.revision, `projection ref "${ref.id}" revision`);
    if (ref.offset !== undefined && !isFiniteVec3(ref.offset)) {
      throw new Error(`Projection ref "${ref.id}" offset must be a finite vec3`);
    }

    const nextSnap = nextById.get(ref.sourceElementId);
    if (!nextSnap) {
      missingCount += 1;
      entries.push({
        refId: ref.id,
        sourceElementId: ref.sourceElementId,
        targetInstanceId: ref.targetInstanceId,
        status: 'missing',
        previousRevision: ref.revision,
        currentRevision: nextRevision,
        worldOrigin: null,
        worldNormal: null,
      });
      continue;
    }

    const worldOrigin = ref.offset
      ? addVec3(nextSnap.worldOrigin, ref.offset)
      : nextSnap.worldOrigin;
    const prevSnap = prevById.get(ref.sourceElementId);

    const moved =
      !prevSnap ||
      vec3DiffExceeds(prevSnap.worldOrigin, nextSnap.worldOrigin, tolerance) ||
      vec3DiffExceeds(prevSnap.worldNormal, nextSnap.worldNormal, tolerance);

    if (moved) {
      updatedCount += 1;
      entries.push({
        refId: ref.id,
        sourceElementId: ref.sourceElementId,
        targetInstanceId: ref.targetInstanceId,
        status: 'updated',
        previousRevision: ref.revision,
        currentRevision: nextSnap.revision,
        worldOrigin,
        worldNormal: nextSnap.worldNormal,
      });
    } else if (ref.revision < nextSnap.revision) {
      staleCount += 1;
      entries.push({
        refId: ref.id,
        sourceElementId: ref.sourceElementId,
        targetInstanceId: ref.targetInstanceId,
        status: 'stale',
        previousRevision: ref.revision,
        currentRevision: nextSnap.revision,
        worldOrigin,
        worldNormal: nextSnap.worldNormal,
      });
    } else {
      unchangedCount += 1;
      entries.push({
        refId: ref.id,
        sourceElementId: ref.sourceElementId,
        targetInstanceId: ref.targetInstanceId,
        status: 'unchanged',
        previousRevision: ref.revision,
        currentRevision: nextSnap.revision,
        worldOrigin,
        worldNormal: nextSnap.worldNormal,
      });
    }
  }

  return {
    revision: nextRevision,
    entries,
    updatedCount,
    unchangedCount,
    staleCount,
    missingCount,
    hasDrift: updatedCount > 0 || staleCount > 0 || missingCount > 0,
  };
}
