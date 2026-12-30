import { isFiniteVec3 } from './internal-helpers.js';
import type {
  AssemblyDslSpec,
  AssemblyInstanceSpec,
  AssemblyJointKind,
  AssemblyJointSpec,
  AssemblyMateConnectorSpec,
  AssemblyMateKind,
  AssemblyMateSpec,
  AssemblyTransform,
  AssemblyVec3,
} from './assembly-dsl.js';

export type AssemblyNodeKind =
  | 'Assembly'
  | 'Instance'
  | 'MateConnector'
  | 'Mate'
  | 'Joint';

export interface MateConnectorProps {
  readonly id: string;
  readonly instanceId?: string;
  readonly origin: AssemblyVec3;
  readonly normal: AssemblyVec3;
  readonly label?: string;
}

export interface MateConnectorNode {
  readonly kind: 'MateConnector';
  readonly props: MateConnectorProps;
}

export interface MateProps {
  readonly id: string;
  readonly kind: AssemblyMateKind;
  readonly connectorA: string;
  readonly connectorB: string;
  readonly value?: number;
}

export interface MateNode {
  readonly kind: 'Mate';
  readonly props: MateProps;
}

export interface JointProps {
  readonly id: string;
  readonly kind: AssemblyJointKind;
  readonly mateId: string;
  readonly min?: number;
  readonly max?: number;
  readonly initial?: number;
}

export interface JointNode {
  readonly kind: 'Joint';
  readonly props: JointProps;
}

export interface InstanceProps {
  readonly id: string;
  readonly partId: string;
  readonly name?: string;
  readonly parentId?: string;
  readonly transform?: AssemblyTransform;
  readonly suppressed?: boolean;
  readonly children?: readonly (InstanceNode | MateConnectorNode)[];
}

export interface InstanceNode {
  readonly kind: 'Instance';
  readonly props: InstanceProps;
}

export type AssemblyChildNode =
  | InstanceNode
  | MateConnectorNode
  | MateNode
  | JointNode;

export interface AssemblyProps {
  readonly name: string;
  readonly version?: 1;
  readonly children?: readonly AssemblyChildNode[];
}

export interface AssemblyNode {
  readonly kind: 'Assembly';
  readonly props: AssemblyProps;
}

export function Assembly(props: AssemblyProps): AssemblyNode {
  return { kind: 'Assembly', props };
}

export function Instance(props: InstanceProps): InstanceNode {
  return { kind: 'Instance', props };
}

export function MateConnector(props: MateConnectorProps): MateConnectorNode {
  return { kind: 'MateConnector', props };
}

export function Mate(props: MateProps): MateNode {
  return { kind: 'Mate', props };
}

export function Joint(props: JointProps): JointNode {
  return { kind: 'Joint', props };
}

function assertNonEmptyId(seen: Set<string>, id: string, label: string): void {
  if (typeof id !== 'string' || id.trim().length === 0) {
    throw new Error(`${label} id must be a non-empty string`);
  }
  if (seen.has(id)) {
    throw new Error(`Duplicate ${label} id: "${id}"`);
  }
  seen.add(id);
}

interface CompileTreeState {
  readonly instances: AssemblyInstanceSpec[];
  readonly connectors: AssemblyMateConnectorSpec[];
  readonly instanceIds: Set<string>;
  readonly connectorIds: Set<string>;
}

function visitAssemblyConnectorNode(
  st: CompileTreeState,
  node: MateConnectorNode,
  inheritedInstanceId?: string,
): void {
  const { id, instanceId, origin, normal, label } = node.props;
  assertNonEmptyId(st.connectorIds, id, 'connector');
  const resolvedInstanceId = instanceId ?? inheritedInstanceId;
  if (!resolvedInstanceId || resolvedInstanceId.trim().length === 0) {
    throw new Error(`Connector "${id}" requires an instanceId or must be nested inside an Instance`);
  }
  if (!isFiniteVec3(origin) || !isFiniteVec3(normal)) {
    throw new Error(`Connector "${id}" origin and normal must be finite vec3 values`);
  }
  st.connectors.push({
    id,
    instanceId: resolvedInstanceId,
    origin,
    normal,
    ...(label !== undefined ? { label } : {}),
  });
}

function visitAssemblyInstanceNode(
  st: CompileTreeState,
  node: InstanceNode,
  inheritedParentId?: string,
): void {
  const { id, partId, name, parentId, transform, suppressed, children } = node.props;
  assertNonEmptyId(st.instanceIds, id, 'instance');
  if (typeof partId !== 'string' || partId.trim().length === 0) {
    throw new Error(`Instance "${id}" partId must be a non-empty string`);
  }
  if (transform) {
    if (!isFiniteVec3(transform.position) || !isFiniteVec3(transform.rotationDeg)) {
      throw new Error(`Instance "${id}" transform must contain finite vec3 values`);
    }
  }
  const resolvedParentId = parentId ?? inheritedParentId;
  const spec: AssemblyInstanceSpec = {
    id,
    partId,
    ...(name !== undefined ? { name } : {}),
    ...(resolvedParentId !== undefined ? { parentId: resolvedParentId } : {}),
    ...(transform !== undefined ? { transform } : {}),
    ...(suppressed !== undefined ? { suppressed } : {}),
  };
  st.instances.push(spec);

  for (const child of children ?? []) {
    if (child.kind === 'Instance') {
      visitAssemblyInstanceNode(st, child, id);
    } else if (child.kind === 'MateConnector') {
      visitAssemblyConnectorNode(st, child, id);
    }
  }
}

function buildDecompiledInstanceNode(
  inst: AssemblyInstanceSpec,
  childrenByParent: ReadonlyMap<string | undefined, AssemblyInstanceSpec[]>,
  connectorsByInst: ReadonlyMap<string, MateConnectorNode[]>,
): InstanceNode {
  const childInstances = (childrenByParent.get(inst.id) ?? []).map((child) =>
    buildDecompiledInstanceNode(child, childrenByParent, connectorsByInst),
  );
  const childConnectors = connectorsByInst.get(inst.id) ?? [];
  const children: (InstanceNode | MateConnectorNode)[] = [
    ...childConnectors,
    ...childInstances,
  ];
  return Instance({
    id: inst.id,
    partId: inst.partId,
    ...(inst.name !== undefined ? { name: inst.name } : {}),
    ...(inst.parentId !== undefined ? { parentId: inst.parentId } : {}),
    ...(inst.transform !== undefined ? { transform: inst.transform } : {}),
    ...(inst.suppressed !== undefined ? { suppressed: inst.suppressed } : {}),
    ...(children.length > 0 ? { children } : {}),
  });
}

export function compileAssemblyTree(root: AssemblyNode): AssemblyDslSpec {
  if (!root || root.kind !== 'Assembly') {
    throw new Error('compileAssemblyTree expects an Assembly root node');
  }
  const version = root.props.version ?? 1;
  if (version !== 1) {
    throw new Error(`Unsupported Assembly version: ${String(version)}`);
  }
  if (typeof root.props.name !== 'string' || root.props.name.trim().length === 0) {
    throw new Error('Assembly name must be a non-empty string');
  }

  const instances: AssemblyInstanceSpec[] = [];
  const connectors: AssemblyMateConnectorSpec[] = [];
  const mates: AssemblyMateSpec[] = [];
  const joints: AssemblyJointSpec[] = [];

  const instanceIds = new Set<string>();
  const connectorIds = new Set<string>();
  const mateIds = new Set<string>();
  const jointIds = new Set<string>();

  const treeState: CompileTreeState = {
    instances,
    connectors,
    instanceIds,
    connectorIds,
  };

  for (const child of root.props.children ?? []) {
    if (child.kind === 'Instance') {
      visitAssemblyInstanceNode(treeState, child);
    } else if (child.kind === 'MateConnector') {
      visitAssemblyConnectorNode(treeState, child);
    } else if (child.kind === 'Mate') {
      assertNonEmptyId(mateIds, child.props.id, 'mate');
      mates.push({
        id: child.props.id,
        kind: child.props.kind,
        connectorA: child.props.connectorA,
        connectorB: child.props.connectorB,
        ...(child.props.value !== undefined ? { value: child.props.value } : {}),
      });
    } else if (child.kind === 'Joint') {
      assertNonEmptyId(jointIds, child.props.id, 'joint');
      joints.push({
        id: child.props.id,
        kind: child.props.kind,
        mateId: child.props.mateId,
        ...(child.props.min !== undefined ? { min: child.props.min } : {}),
        ...(child.props.max !== undefined ? { max: child.props.max } : {}),
        ...(child.props.initial !== undefined ? { initial: child.props.initial } : {}),
      });
    }
  }

  for (const inst of instances) {
    if (inst.parentId !== undefined && !instanceIds.has(inst.parentId)) {
      throw new Error(`Instance "${inst.id}" references unknown parent "${inst.parentId}"`);
    }
  }
  for (const conn of connectors) {
    if (!instanceIds.has(conn.instanceId)) {
      throw new Error(`Connector "${conn.id}" references unknown instance "${conn.instanceId}"`);
    }
  }
  for (const mate of mates) {
    if (!connectorIds.has(mate.connectorA)) {
      throw new Error(`Mate "${mate.id}" references unknown connectorA "${mate.connectorA}"`);
    }
    if (!connectorIds.has(mate.connectorB)) {
      throw new Error(`Mate "${mate.id}" references unknown connectorB "${mate.connectorB}"`);
    }
  }
  for (const joint of joints) {
    if (!mateIds.has(joint.mateId)) {
      throw new Error(`Joint "${joint.id}" references unknown mate "${joint.mateId}"`);
    }
  }

  return {
    version: 1,
    name: root.props.name,
    instances,
    connectors,
    mates,
    joints,
  };
}

export function decompileAssemblyToTree(spec: AssemblyDslSpec): AssemblyNode {
  if (!spec || spec.version !== 1) {
    throw new Error('decompileAssemblyToTree requires a version 1 AssemblyDslSpec');
  }

  const connectorsByInst = new Map<string, MateConnectorNode[]>();
  for (const conn of spec.connectors) {
    const list = connectorsByInst.get(conn.instanceId) ?? [];
    list.push(
      MateConnector({
        id: conn.id,
        instanceId: conn.instanceId,
        origin: conn.origin,
        normal: conn.normal,
        ...(conn.label !== undefined ? { label: conn.label } : {}),
      }),
    );
    connectorsByInst.set(conn.instanceId, list);
  }

  const childrenByParent = new Map<string | undefined, AssemblyInstanceSpec[]>();
  for (const inst of spec.instances) {
    const list = childrenByParent.get(inst.parentId) ?? [];
    list.push(inst);
    childrenByParent.set(inst.parentId, list);
  }

  const rootInstances = (childrenByParent.get(undefined) ?? []).map((inst) =>
    buildDecompiledInstanceNode(inst, childrenByParent, connectorsByInst),
  );
  const mateNodes = spec.mates.map((m) =>
    Mate({
      id: m.id,
      kind: m.kind,
      connectorA: m.connectorA,
      connectorB: m.connectorB,
      ...(m.value !== undefined ? { value: m.value } : {}),
    }),
  );
  const jointNodes = spec.joints.map((j) =>
    Joint({
      id: j.id,
      kind: j.kind,
      mateId: j.mateId,
      ...(j.min !== undefined ? { min: j.min } : {}),
      ...(j.max !== undefined ? { max: j.max } : {}),
      ...(j.initial !== undefined ? { initial: j.initial } : {}),
    }),
  );

  return Assembly({
    name: spec.name,
    version: 1,
    children: [...rootInstances, ...mateNodes, ...jointNodes],
  });
}
