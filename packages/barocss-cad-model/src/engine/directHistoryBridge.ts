// Direct-First + History-Backed Hybrid Manipulation Bridge (#2192 Item 4).
// Converts direct face/edge manipulations (push-pull, move, rotate, fillet, chamfer, delete-face)
// into clean, coalesced, optionally parameterized History nodes on StudioDoc, and supports
// collapsing/freezing History chains into exact lossless `base-feature` B-rep checkpoints.
import {
  resolveDim,
  type BodyRef,
  type Dim,
  type ModelNode,
  type StudioDoc,
} from '../doc/types';
import { prefixDoc } from '../doc/graph';
import { featureId } from '../doc/ids';
import { evaluateDoc, snapshotOf } from './evaluate';
import { captureSignatures } from './references';
import { refusal } from './refusal';

export type DirectHistoryAction =
  | {
    readonly kind: 'push-pull-face';
    readonly outputKey: string;
    readonly faces: readonly string[];
    readonly distance: number;
    readonly parameterName?: string;
    readonly name?: string;
  }
  | {
    readonly kind: 'move-faces';
    readonly outputKey: string;
    readonly faces: readonly string[];
    readonly offset: readonly [number, number, number];
    readonly name?: string;
  }
  | {
    readonly kind: 'rotate-faces';
    readonly outputKey: string;
    readonly faces: readonly string[];
    readonly pivot: readonly [number, number, number];
    readonly axis: readonly [number, number, number];
    readonly angleDeg: number;
    readonly name?: string;
  }
  | {
    readonly kind: 'fillet-edges';
    readonly outputKey: string;
    readonly edges: readonly string[];
    readonly radius: number;
    readonly parameterName?: string;
    readonly name?: string;
  }
  | {
    readonly kind: 'chamfer-edges';
    readonly outputKey: string;
    readonly edges: readonly string[];
    readonly distance: number;
    readonly parameterName?: string;
    readonly name?: string;
  }
  | {
    readonly kind: 'delete-faces';
    readonly outputKey: string;
    readonly faces: readonly string[];
    readonly name?: string;
  };

export interface DirectHistoryOptions {
  /** Merge consecutive direct edits on the exact same faces/edges into the tail node (default: true). */
  readonly coalesce?: boolean;
  /** Verify the updated StudioDoc evaluates cleanly before returning (default: false). */
  readonly validateEval?: boolean;
}

export interface DirectHistoryResult {
  readonly doc: StudioDoc;
  readonly outcome: 'appended' | 'coalesced' | 'cancelled-noop';
  readonly nodeIndex: number;
  readonly nodeId: string;
  readonly parameterName?: string;
}

export interface FreezeHistoryResult {
  readonly doc: StudioDoc;
  readonly outputKey: string;
  readonly baseNodeId: string;
  readonly collapsedNodeCount: number;
}

function sameSortedStrings(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  for (let i = 0; i < sa.length; i++) if (sa[i] !== sb[i]) return false;
  return true;
}

function allocId(doc: StudioDoc): { readonly id: string; readonly nextId: number } {
  const taken = new Set(doc.nodes.map((n, i) => featureId(doc.nodes, i)));
  let k = Math.max(doc.nextId ?? doc.nodes.length, doc.nodes.length);
  while (taken.has(`n${k}`)) k++;
  return { id: `n${k}`, nextId: k + 1 };
}

function requireOutputRef(doc: StudioDoc, outputKey: string): BodyRef {
  const ref = doc.outputs[outputKey];
  if (!ref) throw refusal('BAD_REFERENCE', `Output "${outputKey}" not found in document.`);
  return ref;
}

function countOutputRefConsumers(doc: StudioDoc, targetNodeIdx: number): number {
  let refs = 0;
  for (const outRef of Object.values(doc.outputs)) {
    if (outRef.node === targetNodeIdx) refs++;
  }
  for (const node of doc.nodes) {
    const raw = node as unknown as Record<string, unknown>;
    for (const key of ['parent', 'left', 'right', 'tool'] as const) {
      const val = raw[key];
      if (val && typeof val === 'object' && (val as BodyRef).node === targetNodeIdx) refs++;
    }
  }
  return refs;
}

function withParam(doc: StudioDoc, paramName: string | undefined, value: number): { readonly doc: StudioDoc; readonly dim: Dim } {
  if (!paramName) return { doc, dim: value };
  return {
    doc: { ...doc, parameters: { ...doc.parameters, [paramName]: value } },
    dim: { parameter: paramName },
  };
}

/**
 * Apply a direct-modeling edit (push-pull, move/rotate faces, fillet, chamfer, delete-face) to a
 * StudioDoc as a first-class History node, automatically coalescing consecutive drags on the same
 * entities (eliminating net-zero no-ops) and optionally promoting dimensions into live parameters.
 */
export function applyDirectEditToHistory(
  doc: StudioDoc,
  action: DirectHistoryAction,
  options: DirectHistoryOptions = {},
): DirectHistoryResult {
  const coalesce = options.coalesce !== false;
  const tailRef = requireOutputRef(doc, action.outputKey);
  const tailIdx = tailRef.node;
  const tailNode = doc.nodes[tailIdx];
  const canCoalesceTail = coalesce && tailRef.side === 'solid' && countOutputRefConsumers(doc, tailIdx) === 1;

  let nextDoc: StudioDoc = {
    ...doc,
    parameters: { ...doc.parameters },
    nodes: [...doc.nodes],
    outputs: { ...doc.outputs },
  };
  let outcome: DirectHistoryResult['outcome'] = 'appended';
  let resultIdx = -1;
  let resultId = '';
  let usedParam: string | undefined;

  if (action.kind === 'push-pull-face') {
    if (!action.faces.length) throw refusal('VALUE', 'push-pull-face requires at least one face.');
    if (!Number.isFinite(action.distance)) throw refusal('VALUE', 'push-pull-face distance must be finite.');

    // Coalesce into tail offset-face or transform-face(normal-offset) on identical face set
    if (canCoalesceTail && tailNode?.kind === 'offset-face' && typeof tailNode.distance === 'number' && sameSortedStrings(tailNode.faces, action.faces)) {
      const combined = tailNode.distance + action.distance;
      if (Math.abs(combined) <= 1e-9) {
        // Net-zero push-pull cancels the direct edit node cleanly!
        nextDoc.outputs[action.outputKey] = tailNode.parent;
        nextDoc.nodes.splice(tailIdx, 1);
        return finalizeResult(nextDoc, 'cancelled-noop', tailNode.parent.node, featureId(nextDoc.nodes, tailNode.parent.node), undefined, options);
      }
      nextDoc.nodes[tailIdx] = { ...tailNode, distance: combined };
      outcome = 'coalesced';
      resultIdx = tailIdx;
      resultId = featureId(nextDoc.nodes, tailIdx);
    } else if (
      canCoalesceTail
      && tailNode?.kind === 'transform-face'
      && tailNode.mode === 'normal-offset'
      && tailNode.distance !== undefined
      && sameSortedStrings(tailNode.faces, action.faces)
    ) {
      const prevDist = resolveDim(tailNode.distance, nextDoc.parameters) ?? 0;
      const combined = prevDist + action.distance;
      if (Math.abs(combined) <= 1e-9) {
        nextDoc.outputs[action.outputKey] = tailNode.parent;
        nextDoc.nodes.splice(tailIdx, 1);
        return finalizeResult(nextDoc, 'cancelled-noop', tailNode.parent.node, featureId(nextDoc.nodes, tailNode.parent.node), undefined, options);
      }
      const pName = action.parameterName ?? (typeof tailNode.distance === 'object' && 'parameter' in tailNode.distance ? tailNode.distance.parameter : undefined);
      const bound = withParam(nextDoc, pName, combined);
      nextDoc = bound.doc;
      usedParam = pName;
      nextDoc.nodes[tailIdx] = { ...tailNode, distance: bound.dim };
      outcome = 'coalesced';
      resultIdx = tailIdx;
      resultId = featureId(nextDoc.nodes, tailIdx);
    } else {
      const alloc = allocId(nextDoc);
      resultIdx = nextDoc.nodes.length;
      resultId = alloc.id;
      if (action.faces.length === 1) {
        const prevEval = evaluateDoc(doc, 0);
        const newNode: ModelNode = {
          id: alloc.id,
          kind: 'offset-face',
          parent: tailRef,
          faces: [action.faces[0]],
          distance: action.distance,
        };
        nextDoc.nodes = [...nextDoc.nodes, newNode];
        nextDoc.outputs[action.outputKey] = { node: resultIdx, side: 'solid' };
        nextDoc.nextId = alloc.nextId;
        if (prevEval.ok) {
          nextDoc = captureSignatures(nextDoc, prevEval.bodies);
        }
      } else {
        const bound = withParam(nextDoc, action.parameterName, action.distance);
        nextDoc = bound.doc;
        usedParam = action.parameterName;
        const newNode: ModelNode = {
          id: alloc.id,
          kind: 'transform-face',
          parent: tailRef,
          faces: [...action.faces],
          mode: 'normal-offset',
          distance: bound.dim,
        };
        nextDoc.nodes = [...nextDoc.nodes, newNode];
        nextDoc.outputs[action.outputKey] = { node: resultIdx, side: 'solid' };
        nextDoc.nextId = alloc.nextId;
      }
    }
  } else if (action.kind === 'move-faces') {
    if (!action.faces.length) throw refusal('VALUE', 'move-faces requires at least one face.');
    if (
      canCoalesceTail
      && tailNode?.kind === 'transform-face'
      && tailNode.mode === 'translate'
      && tailNode.offset
      && sameSortedStrings(tailNode.faces, action.faces)
    ) {
      const prev: [number, number, number] = [
        resolveDim(tailNode.offset[0], nextDoc.parameters) ?? 0,
        resolveDim(tailNode.offset[1], nextDoc.parameters) ?? 0,
        resolveDim(tailNode.offset[2], nextDoc.parameters) ?? 0,
      ];
      const combined: [number, number, number] = [
        prev[0] + action.offset[0],
        prev[1] + action.offset[1],
        prev[2] + action.offset[2],
      ];
      if (Math.hypot(combined[0], combined[1], combined[2]) <= 1e-9) {
        nextDoc.outputs[action.outputKey] = tailNode.parent;
        nextDoc.nodes.splice(tailIdx, 1);
        return finalizeResult(nextDoc, 'cancelled-noop', tailNode.parent.node, featureId(nextDoc.nodes, tailNode.parent.node), undefined, options);
      }
      nextDoc.nodes[tailIdx] = { ...tailNode, offset: combined };
      outcome = 'coalesced';
      resultIdx = tailIdx;
      resultId = featureId(nextDoc.nodes, tailIdx);
    } else {
      const alloc = allocId(nextDoc);
      resultIdx = nextDoc.nodes.length;
      resultId = alloc.id;
      const newNode: ModelNode = {
        id: alloc.id,
        kind: 'transform-face',
        parent: tailRef,
        faces: [...action.faces],
        mode: 'translate',
        offset: [action.offset[0], action.offset[1], action.offset[2]],
      };
      nextDoc.nodes = [...nextDoc.nodes, newNode];
      nextDoc.outputs[action.outputKey] = { node: resultIdx, side: 'solid' };
      nextDoc.nextId = alloc.nextId;
    }
  } else if (action.kind === 'rotate-faces') {
    if (!action.faces.length) throw refusal('VALUE', 'rotate-faces requires at least one face.');
    const alloc = allocId(nextDoc);
    resultIdx = nextDoc.nodes.length;
    resultId = alloc.id;
    const newNode: ModelNode = {
      id: alloc.id,
      kind: 'transform-face',
      parent: tailRef,
      faces: [...action.faces],
      mode: 'rotate',
      pivot: [action.pivot[0], action.pivot[1], action.pivot[2]],
      axis: [action.axis[0], action.axis[1], action.axis[2]],
      angle: action.angleDeg,
    };
    nextDoc.nodes = [...nextDoc.nodes, newNode];
    nextDoc.outputs[action.outputKey] = { node: resultIdx, side: 'solid' };
    nextDoc.nextId = alloc.nextId;
  } else if (action.kind === 'fillet-edges') {
    if (!action.edges.length) throw refusal('VALUE', 'fillet-edges requires at least one edge.');
    if (!(action.radius > 0)) throw refusal('VALUE', 'fillet-edges radius must be positive.');
    if (canCoalesceTail && tailNode?.kind === 'fillet' && sameSortedStrings(tailNode.edges, action.edges)) {
      const pName = action.parameterName ?? (tailNode.radius && typeof tailNode.radius === 'object' && 'parameter' in tailNode.radius ? tailNode.radius.parameter : undefined);
      const bound = withParam(nextDoc, pName, action.radius);
      nextDoc = bound.doc;
      usedParam = pName;
      nextDoc.nodes[tailIdx] = { ...tailNode, radius: bound.dim } as ModelNode;
      outcome = 'coalesced';
      resultIdx = tailIdx;
      resultId = featureId(nextDoc.nodes, tailIdx);
    } else {
      const alloc = allocId(nextDoc);
      resultIdx = nextDoc.nodes.length;
      resultId = alloc.id;
      const bound = withParam(nextDoc, action.parameterName, action.radius);
      nextDoc = bound.doc;
      usedParam = action.parameterName;
      const newNode: ModelNode = {
        id: alloc.id,
        kind: 'fillet',
        parent: tailRef,
        edges: [...action.edges],
        radius: bound.dim,
      };
      nextDoc.nodes = [...nextDoc.nodes, newNode];
      nextDoc.outputs[action.outputKey] = { node: resultIdx, side: 'solid' };
      nextDoc.nextId = alloc.nextId;
    }
  } else if (action.kind === 'chamfer-edges') {
    if (!action.edges.length) throw refusal('VALUE', 'chamfer-edges requires at least one edge.');
    if (!(action.distance > 0)) throw refusal('VALUE', 'chamfer-edges distance must be positive.');
    if (canCoalesceTail && tailNode?.kind === 'chamfer' && sameSortedStrings(tailNode.edges, action.edges)) {
      const pName = action.parameterName ?? (typeof tailNode.distance === 'object' && 'parameter' in tailNode.distance ? tailNode.distance.parameter : undefined);
      const bound = withParam(nextDoc, pName, action.distance);
      nextDoc = bound.doc;
      usedParam = pName;
      nextDoc.nodes[tailIdx] = { ...tailNode, distance: bound.dim };
      outcome = 'coalesced';
      resultIdx = tailIdx;
      resultId = featureId(nextDoc.nodes, tailIdx);
    } else {
      const alloc = allocId(nextDoc);
      resultIdx = nextDoc.nodes.length;
      resultId = alloc.id;
      const bound = withParam(nextDoc, action.parameterName, action.distance);
      nextDoc = bound.doc;
      usedParam = action.parameterName;
      const newNode: ModelNode = {
        id: alloc.id,
        kind: 'chamfer',
        parent: tailRef,
        edges: [...action.edges],
        distance: bound.dim,
      };
      nextDoc.nodes = [...nextDoc.nodes, newNode];
      nextDoc.outputs[action.outputKey] = { node: resultIdx, side: 'solid' };
      nextDoc.nextId = alloc.nextId;
    }
  } else {
    if (action.faces.length !== 1) throw refusal('VALUE', 'delete-faces currently binds one seed face (coaxial expansion is automatic).');
    const alloc = allocId(nextDoc);
    resultIdx = nextDoc.nodes.length;
    resultId = alloc.id;
    const newNode: ModelNode = {
      id: alloc.id,
      kind: 'delete-face',
      parent: tailRef,
      faces: [action.faces[0]],
    };
    nextDoc.nodes = [...nextDoc.nodes, newNode];
    nextDoc.outputs[action.outputKey] = { node: resultIdx, side: 'solid' };
    nextDoc.nextId = alloc.nextId;
  }

  return finalizeResult(nextDoc, outcome, resultIdx, resultId, usedParam, options);
}

function finalizeResult(
  doc: StudioDoc,
  outcome: DirectHistoryResult['outcome'],
  nodeIndex: number,
  nodeId: string,
  parameterName: string | undefined,
  options: DirectHistoryOptions,
): DirectHistoryResult {
  if (options.validateEval) {
    const ev = evaluateDoc(doc, 1);
    if (!ev.ok) {
      const msg = typeof ev.error === 'string' ? ev.error : JSON.stringify(ev.error);
      throw refusal('VALUE', `Direct-to-History edit failed evaluation: ${msg}`);
    }
  }
  return { doc, outcome, nodeIndex, nodeId, ...(parameterName ? { parameterName } : {}) };
}

/**
 * Promote an existing numeric direct-edit node (`offset-face`, `transform-face`, `fillet`, `chamfer`)
 * into a live named parameter on `doc.parameters`.
 */
export function promoteDirectEditToParameter(
  doc: StudioDoc,
  nodeIndex: number,
  parameterName: string,
): StudioDoc {
  const node = doc.nodes[nodeIndex];
  if (!node) throw refusal('BAD_REFERENCE', `Node index ${nodeIndex} not found.`);
  if (!parameterName.trim()) throw refusal('VALUE', 'parameterName must be non-empty.');

  const nodes = [...doc.nodes];
  const parameters = { ...doc.parameters };

  if (node.kind === 'fillet' && node.radius !== undefined) {
    const val = resolveDim(node.radius, doc.parameters);
    if (val === null) throw refusal('VALUE', 'Cannot resolve fillet radius.');
    parameters[parameterName] = val;
    nodes[nodeIndex] = { ...node, radius: { parameter: parameterName } } as ModelNode;
  } else if (node.kind === 'chamfer') {
    const val = resolveDim(node.distance, doc.parameters);
    if (val === null) throw refusal('VALUE', 'Cannot resolve chamfer distance.');
    parameters[parameterName] = val;
    nodes[nodeIndex] = { ...node, distance: { parameter: parameterName } };
  } else if (node.kind === 'transform-face' && node.mode === 'normal-offset' && node.distance !== undefined) {
    const val = resolveDim(node.distance, doc.parameters);
    if (val === null) throw refusal('VALUE', 'Cannot resolve transform-face distance.');
    parameters[parameterName] = val;
    nodes[nodeIndex] = { ...node, distance: { parameter: parameterName } };
  } else if (node.kind === 'offset-face' && typeof node.distance === 'number') {
    parameters[parameterName] = node.distance;
    if (node.faces.length === 1) {
      // Single-face normal push/pull promotes cleanly to axis-projected `transform-face(mode: 'translate')`
      // since kernel `normal-offset` requires >= 2 faces and `featureSpecs` forbids extra keys like `name`.
      const faceTarget = node.faces[0];
      let normal: [number, number, number] = [0, 0, 1];
      const parentEv = evaluateDoc(prefixDoc(doc, nodeIndex), 0);
      if (parentEv.ok) {
        const parentBody = parentEv.bodies.find(
          b => b.ref?.node === node.parent.node && b.ref.side === node.parent.side,
        ) ?? parentEv.bodies[0];
        const matchedFace = parentBody?.mesh.faces.find(
          f => (f.nativePlaneName ?? f.name.split('+')[0]) === faceTarget || f.name === faceTarget,
        );
        if (matchedFace?.normal) {
          const [nx, ny, nz] = matchedFace.normal;
          const nLen = Math.hypot(nx, ny, nz);
          if (nLen > 1e-9) normal = [nx / nLen, ny / nLen, nz / nLen];
        }
      }
      const axisDim = (c: number): Dim => {
        if (Math.abs(c) <= 1e-7) return 0;
        if (Math.abs(c - 1) <= 1e-6) return { parameter: parameterName };
        if (Math.abs(c + 1) <= 1e-6) return { expr: `-${parameterName}` };
        return { expr: `${Number(c.toFixed(8))} * ${parameterName}` };
      };
      nodes[nodeIndex] = {
        ...((node as { id?: string }).id ? { id: (node as { id?: string }).id } : {}),
        kind: 'transform-face',
        parent: node.parent,
        faces: [...node.faces],
        mode: 'translate',
        offset: [axisDim(normal[0]), axisDim(normal[1]), axisDim(normal[2])],
      } as ModelNode;
    } else {
      nodes[nodeIndex] = {
        ...((node as { id?: string }).id ? { id: (node as { id?: string }).id } : {}),
        kind: 'transform-face',
        parent: node.parent,
        faces: [...node.faces],
        mode: 'normal-offset',
        distance: { parameter: parameterName },
      } as ModelNode;
    }
  } else {
    throw refusal('VALUE', `Node ${nodeIndex} (${node.kind}) cannot be directly promoted to a scalar parameter.`);
  }

  return { ...doc, parameters, nodes };
}

/**
 * History Collapse / Freeze: evaluates `outputKey` to an exact lossless native B-rep
 * and replaces its History chain with a single clean `base-feature` checkpoint (when sole output,
 * compacts the entire node array to 1 node!).
 */
export function freezeHistoryToBaseFeature(
  doc: StudioDoc,
  outputKey: string,
  baseName?: string,
): FreezeHistoryResult {
  const ref = requireOutputRef(doc, outputKey);
  const snap = snapshotOf(doc);
  const fid = featureId(doc.nodes, ref.node);
  const found = snap.outputs.find(o => o.id === fid || o.feature === fid);
  if (!found?.brep) {
    throw refusal('VALUE', `Could not evaluate exact B-rep for output "${outputKey}".`);
  }

  const soleOutput = Object.keys(doc.outputs).length === 1;
  if (soleOutput) {
    const collapsedNodeCount = doc.nodes.length;
    const baseNode: ModelNode = {
      id: 'n0',
      kind: 'base-feature',
      name: baseName ?? `Frozen ${outputKey}`,
      brep: found.brep,
      units: 'mm',
    };
    return {
      doc: {
        ...doc,
        nodes: [baseNode],
        outputs: { [outputKey]: { node: 0, side: 'solid' } },
        nextId: 1,
      },
      outputKey,
      baseNodeId: 'n0',
      collapsedNodeCount,
    };
  }

  const alloc = allocId(doc);
  const newIdx = doc.nodes.length;
  const baseNode: ModelNode = {
    id: alloc.id,
    kind: 'base-feature',
    name: baseName ?? `Frozen ${outputKey}`,
    brep: found.brep,
    units: 'mm',
  };
  return {
    doc: {
      ...doc,
      nodes: [...doc.nodes, baseNode],
      outputs: { ...doc.outputs, [outputKey]: { node: newIdx, side: 'solid' } },
      nextId: alloc.nextId,
    },
    outputKey,
    baseNodeId: alloc.id,
    collapsedNodeCount: 1,
  };
}
