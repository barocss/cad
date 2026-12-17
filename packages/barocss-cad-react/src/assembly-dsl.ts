export type AssemblyVec3 = readonly [number, number, number];

export interface AssemblyTransform {
  readonly position: AssemblyVec3;
  readonly rotationDeg: AssemblyVec3;
}

export interface AssemblyInstanceSpec {
  readonly id: string;
  readonly partId: string;
  readonly name?: string;
  readonly parentId?: string;
  readonly transform?: AssemblyTransform;
  readonly suppressed?: boolean;
}

export interface AssemblyMateConnectorSpec {
  readonly id: string;
  readonly instanceId: string;
  readonly origin: AssemblyVec3;
  readonly normal: AssemblyVec3;
  readonly label?: string;
}

export type AssemblyMateKind =
  | 'fastened'
  | 'coincident'
  | 'concentric'
  | 'parallel'
  | 'perpendicular'
  | 'distance'
  | 'angle';

export interface AssemblyMateSpec {
  readonly id: string;
  readonly kind: AssemblyMateKind;
  readonly connectorA: string;
  readonly connectorB: string;
  readonly value?: number;
}

export type AssemblyJointKind =
  | 'revolute'
  | 'prismatic'
  | 'cylindrical'
  | 'spherical'
  | 'planar';

export interface AssemblyJointSpec {
  readonly id: string;
  readonly kind: AssemblyJointKind;
  readonly mateId: string;
  readonly min?: number;
  readonly max?: number;
  readonly initial?: number;
}

export interface AssemblyDslSpec {
  readonly version: 1;
  readonly name: string;
  readonly instances: readonly AssemblyInstanceSpec[];
  readonly connectors: readonly AssemblyMateConnectorSpec[];
  readonly mates: readonly AssemblyMateSpec[];
  readonly joints: readonly AssemblyJointSpec[];
}

export interface AssemblyDslSummary {
  readonly orderedInstanceIds: readonly string[];
  readonly instanceCount: number;
  readonly connectorCount: number;
  readonly mateCount: number;
  readonly jointCount: number;
  readonly maxDepth: number;
}

function isFiniteVec3(v: unknown): v is AssemblyVec3 {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    Number.isFinite(v[0]) &&
    Number.isFinite(v[1]) &&
    Number.isFinite(v[2])
  );
}

function assertUniqueId(seen: Set<string>, id: string, label: string): void {
  if (typeof id !== 'string' || id.trim().length === 0) {
    throw new Error(`${label} id must be a non-empty string`);
  }
  if (seen.has(id)) {
    throw new Error(`Duplicate ${label} id: "${id}"`);
  }
  seen.add(id);
}

export function validateAssemblyDsl(spec: AssemblyDslSpec): void {
  if (!spec || typeof spec !== 'object') {
    throw new Error('AssemblyDslSpec must be an object');
  }
  if (spec.version !== 1) {
    throw new Error(`Unsupported AssemblyDslSpec version: ${String((spec as { version: unknown }).version)}`);
  }
  if (typeof spec.name !== 'string' || spec.name.trim().length === 0) {
    throw new Error('AssemblyDslSpec name must be a non-empty string');
  }

  const instanceIds = new Set<string>();
  const parentById = new Map<string, string | undefined>();
  for (const inst of spec.instances) {
    assertUniqueId(instanceIds, inst.id, 'instance');
    if (typeof inst.partId !== 'string' || inst.partId.trim().length === 0) {
      throw new Error(`Instance "${inst.id}" partId must be a non-empty string`);
    }
    if (inst.transform) {
      if (!isFiniteVec3(inst.transform.position)) {
        throw new Error(`Instance "${inst.id}" transform.position must be a finite vec3`);
      }
      if (!isFiniteVec3(inst.transform.rotationDeg)) {
        throw new Error(`Instance "${inst.id}" transform.rotationDeg must be a finite vec3`);
      }
    }
    parentById.set(inst.id, inst.parentId);
  }

  for (const [id, parentId] of parentById) {
    if (parentId !== undefined && !instanceIds.has(parentId)) {
      throw new Error(`Instance "${id}" references unknown parentId "${parentId}"`);
    }
  }

  // Detect cycles in parentId chain.
  for (const id of instanceIds) {
    const visiting = new Set<string>();
    let cur: string | undefined = id;
    while (cur !== undefined) {
      if (visiting.has(cur)) {
        throw new Error(`Cycle detected in instance hierarchy at "${cur}"`);
      }
      visiting.add(cur);
      cur = parentById.get(cur);
    }
  }

  const connectorIds = new Set<string>();
  for (const conn of spec.connectors) {
    assertUniqueId(connectorIds, conn.id, 'connector');
    if (!instanceIds.has(conn.instanceId)) {
      throw new Error(`Connector "${conn.id}" references unknown instanceId "${conn.instanceId}"`);
    }
    if (!isFiniteVec3(conn.origin)) {
      throw new Error(`Connector "${conn.id}" origin must be a finite vec3`);
    }
    if (!isFiniteVec3(conn.normal)) {
      throw new Error(`Connector "${conn.id}" normal must be a finite vec3`);
    }
    if (Math.hypot(conn.normal[0], conn.normal[1], conn.normal[2]) <= 1e-9) {
      throw new Error(`Connector "${conn.id}" normal must be non-zero`);
    }
  }

  const mateIds = new Set<string>();
  for (const mate of spec.mates) {
    assertUniqueId(mateIds, mate.id, 'mate');
    if (!connectorIds.has(mate.connectorA) || !connectorIds.has(mate.connectorB)) {
      throw new Error(`Mate "${mate.id}" references unknown connector`);
    }
    if (mate.connectorA === mate.connectorB) {
      throw new Error(`Mate "${mate.id}" cannot reference the same connector twice`);
    }
    if (mate.value !== undefined && !Number.isFinite(mate.value)) {
      throw new Error(`Mate "${mate.id}" value must be finite`);
    }
  }

  const jointIds = new Set<string>();
  for (const joint of spec.joints) {
    assertUniqueId(jointIds, joint.id, 'joint');
    if (!mateIds.has(joint.mateId)) {
      throw new Error(`Joint "${joint.id}" references unknown mateId "${joint.mateId}"`);
    }
    if (joint.min !== undefined && !Number.isFinite(joint.min)) {
      throw new Error(`Joint "${joint.id}" min must be finite`);
    }
    if (joint.max !== undefined && !Number.isFinite(joint.max)) {
      throw new Error(`Joint "${joint.id}" max must be finite`);
    }
    if (joint.min !== undefined && joint.max !== undefined && joint.min > joint.max) {
      throw new Error(`Joint "${joint.id}" min (${joint.min}) exceeds max (${joint.max})`);
    }
    if (joint.initial !== undefined && !Number.isFinite(joint.initial)) {
      throw new Error(`Joint "${joint.id}" initial must be finite`);
    }
  }
}

export function buildAssemblyDslSummary(spec: AssemblyDslSpec): AssemblyDslSummary {
  validateAssemblyDsl(spec);
  const childrenByParent = new Map<string | undefined, string[]>();
  for (const inst of spec.instances) {
    const list = childrenByParent.get(inst.parentId) ?? [];
    list.push(inst.id);
    childrenByParent.set(inst.parentId, list);
  }

  const orderedInstanceIds: string[] = [];
  let maxDepth = 0;
  const visit = (parentId: string | undefined, depth: number): void => {
    const children = childrenByParent.get(parentId);
    if (!children) return;
    for (const childId of children) {
      orderedInstanceIds.push(childId);
      if (depth > maxDepth) maxDepth = depth;
      visit(childId, depth + 1);
    }
  };
  visit(undefined, 1);

  return {
    orderedInstanceIds,
    instanceCount: spec.instances.length,
    connectorCount: spec.connectors.length,
    mateCount: spec.mates.length,
    jointCount: spec.joints.length,
    maxDepth,
  };
}

export function serializeAssemblyDsl(spec: AssemblyDslSpec): string {
  validateAssemblyDsl(spec);
  return JSON.stringify(spec, null, 2);
}

export function parseAssemblyDsl(json: string): AssemblyDslSpec {
  const parsed = JSON.parse(json) as AssemblyDslSpec;
  validateAssemblyDsl(parsed);
  return parsed;
}
