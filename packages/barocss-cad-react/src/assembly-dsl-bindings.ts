import type {
  AssemblyDslSpec,
  AssemblyTransform,
} from './assembly-dsl.js';

export interface AssemblyParameterSpec {
  readonly name: string;
  readonly value: number;
  readonly min?: number;
  readonly max?: number;
  readonly unit?: 'mm' | 'deg' | 'rad' | 'unitless';
}

export interface AssemblyParameterBinding {
  readonly targetKind: 'instance-position' | 'instance-rotation' | 'mate-value' | 'joint-initial';
  readonly targetId: string;
  readonly axis?: 0 | 1 | 2;
  readonly parameter: string;
  readonly scale?: number;
  readonly offset?: number;
}

export interface AssemblyDslDiff {
  readonly addedInstances: readonly string[];
  readonly removedInstances: readonly string[];
  readonly changedInstances: readonly string[];
  readonly addedMates: readonly string[];
  readonly removedMates: readonly string[];
  readonly changedMates: readonly string[];
  readonly addedJoints: readonly string[];
  readonly removedJoints: readonly string[];
  readonly changedJoints: readonly string[];
}

function assertValidSpecBasic(spec: AssemblyDslSpec): void {
  if (!spec || typeof spec !== 'object' || spec.version !== 1) {
    throw new Error('AssemblyDslSpec must be a version 1 object');
  }
  if (typeof spec.name !== 'string' || spec.name.trim().length === 0) {
    throw new Error('AssemblyDslSpec name must be a non-empty string');
  }
}

function validateParameters(params: readonly AssemblyParameterSpec[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const p of params) {
    if (typeof p.name !== 'string' || p.name.trim().length === 0) {
      throw new Error('Parameter name must be a non-empty string');
    }
    if (map.has(p.name)) {
      throw new Error(`Duplicate parameter name: "${p.name}"`);
    }
    if (!Number.isFinite(p.value)) {
      throw new Error(`Parameter "${p.name}" value must be finite`);
    }
    if (p.min !== undefined && (!Number.isFinite(p.min) || p.value < p.min)) {
      throw new Error(`Parameter "${p.name}" value (${p.value}) is below min (${p.min})`);
    }
    if (p.max !== undefined && (!Number.isFinite(p.max) || p.value > p.max)) {
      throw new Error(`Parameter "${p.name}" value (${p.value}) exceeds max (${p.max})`);
    }
    map.set(p.name, p.value);
  }
  return map;
}

export function applyAssemblyParameters(
  spec: AssemblyDslSpec,
  parameters: readonly AssemblyParameterSpec[],
  bindings: readonly AssemblyParameterBinding[],
): AssemblyDslSpec {
  assertValidSpecBasic(spec);
  const paramMap = validateParameters(parameters);

  const instanceTransforms = new Map<string, { position: [number, number, number]; rotationDeg: [number, number, number] }>();
  for (const inst of spec.instances) {
    const basePos = inst.transform?.position ?? [0, 0, 0];
    const baseRot = inst.transform?.rotationDeg ?? [0, 0, 0];
    instanceTransforms.set(inst.id, {
      position: [basePos[0], basePos[1], basePos[2]],
      rotationDeg: [baseRot[0], baseRot[1], baseRot[2]],
    });
  }
  const mateValues = new Map<string, number | undefined>(spec.mates.map(m => [m.id, m.value]));
  const jointInitials = new Map<string, number | undefined>(spec.joints.map(j => [j.id, j.initial]));
  const touchedInstances = new Set<string>();

  for (const binding of bindings) {
    const raw = paramMap.get(binding.parameter);
    if (raw === undefined) {
      throw new Error(`Unknown parameter "${binding.parameter}" in binding for "${binding.targetId}"`);
    }
    const scale = binding.scale ?? 1;
    const offset = binding.offset ?? 0;
    if (!Number.isFinite(scale) || !Number.isFinite(offset)) {
      throw new Error(`Non-finite scale/offset in binding for "${binding.targetId}"`);
    }
    const computed = raw * scale + offset;
    if (!Number.isFinite(computed)) {
      throw new Error(`Computed binding value is non-finite for "${binding.targetId}"`);
    }

    if (binding.targetKind === 'instance-position' || binding.targetKind === 'instance-rotation') {
      const tr = instanceTransforms.get(binding.targetId);
      if (!tr) {
        throw new Error(`Binding references unknown instanceId "${binding.targetId}"`);
      }
      const axis = binding.axis ?? 0;
      if (binding.targetKind === 'instance-position') {
        tr.position[axis] = computed;
      } else {
        tr.rotationDeg[axis] = computed;
      }
      touchedInstances.add(binding.targetId);
    } else if (binding.targetKind === 'mate-value') {
      if (!mateValues.has(binding.targetId)) {
        throw new Error(`Binding references unknown mateId "${binding.targetId}"`);
      }
      mateValues.set(binding.targetId, computed);
    } else {
      if (!jointInitials.has(binding.targetId)) {
        throw new Error(`Binding references unknown jointId "${binding.targetId}"`);
      }
      jointInitials.set(binding.targetId, computed);
    }
  }

  return {
    ...spec,
    instances: spec.instances.map(inst => {
      if (!touchedInstances.has(inst.id)) return inst;
      const tr = instanceTransforms.get(inst.id)!;
      const transform: AssemblyTransform = {
        position: [tr.position[0], tr.position[1], tr.position[2]],
        rotationDeg: [tr.rotationDeg[0], tr.rotationDeg[1], tr.rotationDeg[2]],
      };
      return { ...inst, transform };
    }),
    mates: spec.mates.map(m => {
      const v = mateValues.get(m.id);
      return v === m.value ? m : { ...m, value: v };
    }),
    joints: spec.joints.map(j => {
      const v = jointInitials.get(j.id);
      return v === j.initial ? j : { ...j, initial: v };
    }),
  };
}

function diffById<T extends { readonly id: string }>(
  prev: readonly T[],
  next: readonly T[],
): { added: string[]; removed: string[]; changed: string[] } {
  const prevMap = new Map(prev.map(item => [item.id, JSON.stringify(item)]));
  const nextMap = new Map(next.map(item => [item.id, JSON.stringify(item)]));
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];

  for (const [id, json] of nextMap) {
    if (!prevMap.has(id)) {
      added.push(id);
    } else if (prevMap.get(id) !== json) {
      changed.push(id);
    }
  }
  for (const id of prevMap.keys()) {
    if (!nextMap.has(id)) {
      removed.push(id);
    }
  }
  return { added, removed, changed };
}

export function diffAssemblyDslSpecs(prev: AssemblyDslSpec, next: AssemblyDslSpec): AssemblyDslDiff {
  assertValidSpecBasic(prev);
  assertValidSpecBasic(next);
  const inst = diffById(prev.instances, next.instances);
  const mates = diffById(prev.mates, next.mates);
  const joints = diffById(prev.joints, next.joints);
  return {
    addedInstances: inst.added,
    removedInstances: inst.removed,
    changedInstances: inst.changed,
    addedMates: mates.added,
    removedMates: mates.removed,
    changedMates: mates.changed,
    addedJoints: joints.added,
    removedJoints: joints.removed,
    changedJoints: joints.changed,
  };
}
