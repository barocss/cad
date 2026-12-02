// Remove History: freeze a body's evaluated B-rep into one standalone base-feature node in a single undo step.
import { checkBrep, isFacetFace, type Brep } from '@barocss/cad';
import { bodyKeyFor, featureId, nextSerial, nodeIndexOf } from '../doc/ids';
import { bodyKey, leafBodies, parentsOf } from '../doc/graph';
import { featureLabel } from '../doc/labels';
import { bodyLookRef, lookKey } from '../doc/lookKey';
import type { BodyLook, BodyRef, ModelNode } from '../doc/nodeTypes';
import type { Appearance, RenderSettings } from '../doc/renderTypes';
import { renumber } from '../doc/renumber';
import { isConstructionPlaneNode, isSketchNode, isSolidNode, type StudioDoc } from '../doc/types';
import { snapshotOf, type BodyResult } from '../engine/evaluate';
import { bodyKeyOf } from '../engine/part';
import { refusal } from '../engine/refusal';
import { oneBody, refOf } from './bodyRef';
import type { Command } from './commands';

const ok = { ok: true } as const;
const no = (reason: string) => ({ ok: false as const, reason });

export type RemoveHistoryBlocker = {
  readonly upstreamNode: number;
  readonly upstreamId: string;
  readonly upstreamLabel: string;
  readonly dependentNode?: number;
  readonly dependentId?: string;
  readonly dependentLabel?: string;
  readonly reason: string;
};

export type RemoveHistoryAnalysis =
  | {
    readonly ok: true;
    readonly targetRef: BodyRef;
    readonly toRemove: ReadonlySet<number>;
    readonly keptShared: ReadonlySet<number>;
  }
  | {
    readonly ok: false;
    readonly code: 'REMOVE_HISTORY_UNSUPPORTED' | 'REMOVE_HISTORY_ALREADY_BASE' | 'REMOVE_HISTORY_DEPENDENCY' | 'BAD_REFERENCE';
    readonly title: string;
    readonly reason: string;
    readonly blockers?: readonly RemoveHistoryBlocker[];
  };

function directRefsOf(node: ModelNode, nodes: readonly ModelNode[]): number[] {
  const out = new Set<number>(parentsOf(node));
  const addId = (id: unknown) => {
    if (typeof id !== 'string' || !id) return;
    const idx = nodeIndexOf(nodes, id);
    if (idx >= 0) out.add(idx);
  };
  if (node.kind === 'region-extrude') addId(node.sourceFeature);
  if (node.kind === 'revolve' && node.axisRef) addId(node.axisRef.sourceFeature);
  if (node.kind === 'sketch' && node.pocketFloor) addId(node.pocketFloor.sourceFeature);
  if (node.kind === 'replace-face' || node.kind === 'face-end-extrude' || (node.kind === 'offset-face' && node.target)) {
    out.add(node.target.body.node);
    addId(node.target.feature);
  }
  if (node.kind === 'align') {
    if ('body' in node.target) {
      out.add(node.target.body.node);
      addId(node.target.feature);
    } else {
      out.add(node.target.plane);
    }
    addId(node.source.feature);
  }
  return [...out].filter(i => Number.isInteger(i) && i >= 0 && i < nodes.length);
}

function upstreamClosure(nodes: readonly ModelNode[], rootIdx: number): Set<number> {
  const visited = new Set<number>();
  const stack = [rootIdx];
  while (stack.length) {
    const cur = stack.pop()!;
    if (visited.has(cur) || cur < 0 || cur >= nodes.length) continue;
    visited.add(cur);
    for (const parent of directRefsOf(nodes[cur], nodes)) {
      if (!visited.has(parent)) stack.push(parent);
    }
  }
  return visited;
}

function isPureShareableRoot(nodes: readonly ModelNode[], rootIdx: number, targetIdx: number): boolean {
  const closure = upstreamClosure(nodes, rootIdx);
  for (const idx of closure) {
    if (idx === targetIdx) return false;
    const node = nodes[idx];
    if (!node) return false;
    if (isSketchNode(node)) {
      if (node.kind === 'sketch' && (node.on || node.association || node.pocketFloor || node.planeRef !== undefined)) return false;
      if (node.kind === 'driven-sketch' && node.on) return false;
      continue;
    }
    if (node.kind === 'skeleton') continue;
    if (isSolidNode(node) || isConstructionPlaneNode(node)) return false;
    return false;
  }
  return true;
}

function drivenDimBodyRefs(spec: NonNullable<StudioDoc['drivenDimensions']>[string]): readonly { body: BodyRef; entityKind: 'face' | 'edge'; name: string }[] {
  return spec.kind === 'face-distance'
    ? [{ body: spec.a.body, entityKind: 'face', name: spec.a.face }, { body: spec.b.body, entityKind: 'face', name: spec.b.face }]
    : [{ body: spec.target.body, entityKind: 'edge', name: spec.target.edge }];
}

/**
 * Inspect whether removing history on `targetRef` is safe and identify body-only upstream nodes to collapse
 * versus shared upstream roots or blocking external dependencies.
 */
export function analyzeRemoveHistory(doc: StudioDoc, targetRef: BodyRef, targetFamily?: BodyResult['family']): RemoveHistoryAnalysis {
  const nodes = doc.nodes;
  const targetNode = nodes[targetRef.node];
  if (!targetNode || targetNode.suppressed) {
    return { ok: false, code: 'BAD_REFERENCE', title: 'Body not found', reason: 'The selected body does not point to an active feature.' };
  }
  if (targetFamily === 'faceted' || targetNode.kind === 'mesh' || targetNode.kind === 'decimate') {
    return {
      ok: false,
      code: 'REMOVE_HISTORY_UNSUPPORTED',
      title: 'Convert mesh to B-Rep first',
      reason: 'Remove History requires an exact B-rep body. Convert faceted mesh bodies to B-Rep first.',
    };
  }
  const leaves = leafBodies(nodes);
  if (!leaves.some(l => l.node === targetRef.node && l.side === targetRef.side)) {
    return {
      ok: false,
      code: 'BAD_REFERENCE',
      title: 'Body is consumed',
      reason: 'Select a visible final body to remove its history.',
    };
  }
  const siblingLeaves = leaves.filter(l => l.node === targetRef.node && l.side !== targetRef.side);
  if (siblingLeaves.length > 0) {
    const siblingKeys = siblingLeaves.map(l => bodyKey(l, nodes)).join(', ');
    const targetLabel = featureLabel(targetNode, targetRef.node, nodes);
    const id = featureId(nodes, targetRef.node);
    return {
      ok: false,
      code: 'REMOVE_HISTORY_DEPENDENCY',
      title: 'Shared multi-body feature',
      reason: `Cannot remove history while surviving body ${siblingKeys} also comes from ${targetLabel} (${id}). Delete or isolate sibling bodies first.`,
      blockers: [{ upstreamNode: targetRef.node, upstreamId: id, upstreamLabel: targetLabel, reason: `shared output with ${siblingKeys}` }],
    };
  }

  const upstream = upstreamClosure(nodes, targetRef.node);
  if (upstream.size === 1 && targetNode.kind === 'base-feature') {
    return {
      ok: false,
      code: 'REMOVE_HISTORY_ALREADY_BASE',
      title: 'Already a base feature',
      reason: 'This body is already a frozen base feature with no upstream history.',
    };
  }

  const keptShared = new Set<number>();
  const blockers: RemoveHistoryBlocker[] = [];
  for (let j = 0; j < nodes.length; j++) {
    if (upstream.has(j)) continue;
    const depNode = nodes[j];
    const refs = directRefsOf(depNode, nodes);
    for (const u of refs) {
      if (!upstream.has(u)) continue;
      if (isPureShareableRoot(nodes, u, targetRef.node)) {
        for (const k of upstreamClosure(nodes, u)) keptShared.add(k);
        continue;
      }
      blockers.push({
        upstreamNode: u,
        upstreamId: featureId(nodes, u),
        upstreamLabel: featureLabel(nodes[u], u, nodes),
        dependentNode: j,
        dependentId: featureId(nodes, j),
        dependentLabel: featureLabel(depNode, j, nodes),
        reason: `${featureLabel(depNode, j, nodes)} (${featureId(nodes, j)}) depends on ${featureLabel(nodes[u], u, nodes)} (${featureId(nodes, u)})`,
      });
    }
  }

  if (blockers.length > 0) {
    const first = blockers[0];
    return {
      ok: false,
      code: 'REMOVE_HISTORY_DEPENDENCY',
      title: 'Cannot remove history: other features depend on it',
      reason: `${first.reason}. Suppress or remove dependent features in other bodies first.`,
      blockers,
    };
  }

  const toRemove = new Set<number>([...upstream].filter(idx => !keptShared.has(idx)));
  // Any route bundle referencing a feature that will be collapsed must refuse cleanly.
  if (doc.routeBundles?.length) {
    const removedIds = new Set([...toRemove].map(i => featureId(nodes, i)));
    for (const bundle of doc.routeBundles) {
      for (const member of bundle.members) {
        if (removedIds.has(member.sweepFeatureId) || removedIds.has(member.profileFeatureId)) {
          const hitId = removedIds.has(member.sweepFeatureId) ? member.sweepFeatureId : member.profileFeatureId;
          const idx = nodeIndexOf(nodes, hitId);
          return {
            ok: false,
            code: 'REMOVE_HISTORY_DEPENDENCY',
            title: 'Cannot remove history: route bundle dependency',
            reason: `Route bundle "${bundle.id}" references ${hitId} (${idx >= 0 ? featureLabel(nodes[idx], idx, nodes) : hitId}).`,
          };
        }
      }
    }
  }

  // Driven dimensions referencing intermediate upstream nodes (not the leaf body itself) would break.
  if (doc.drivenDimensions) {
    for (const [name, spec] of Object.entries(doc.drivenDimensions)) {
      for (const entry of drivenDimBodyRefs(spec)) {
        if (toRemove.has(entry.body.node) && (entry.body.node !== targetRef.node || entry.body.side !== targetRef.side)) {
          const u = entry.body.node;
          return {
            ok: false,
            code: 'REMOVE_HISTORY_DEPENDENCY',
            title: 'Cannot remove history: driven dimension dependency',
            reason: `Driven dimension "${name}" depends on upstream feature ${featureLabel(nodes[u], u, nodes)} (${featureId(nodes, u)}).`,
          };
        }
      }
    }
  }

  return { ok: true, targetRef, toRemove, keptShared };
}

/**
 * Find the unique active leaf body controlled by feature node `nodeIndex`, if unambiguous, for History Timeline actions.
 */
export function findBodyForFeatureNode(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  nodeIndex: number,
): { ok: true; bodyIndex: number; body: BodyResult } | { ok: false; reason: string } {
  const leaves = leafBodies(doc.nodes);
  const matching = leaves.filter(leaf => upstreamClosure(doc.nodes, leaf.node).has(nodeIndex));
  if (matching.length === 0) return { ok: false, reason: 'This feature does not belong to an active solid body.' };
  if (matching.length > 1) {
    return {
      ok: false,
      reason: 'Multiple surviving bodies depend on this feature. Select one body directly to remove its history.',
    };
  }
  const target = matching[0];
  const bodyIndex = bodies.findIndex(b => b.ref?.node === target.node && b.ref?.side === target.side);
  if (bodyIndex < 0) return { ok: false, reason: 'Evaluate the body first before removing history.' };
  return { ok: true, bodyIndex, body: bodies[bodyIndex] };
}

function mergeLooks(a?: BodyLook, b?: BodyLook): BodyLook | undefined {
  if (!a && !b) return undefined;
  const merged: BodyLook = {
    ...a,
    ...b,
    ...(a?.faces || b?.faces ? { faces: { ...a?.faces, ...b?.faces } } : {}),
    ...(a?.faceSigs || b?.faceSigs ? { faceSigs: { ...a?.faceSigs, ...b?.faceSigs } } : {}),
    ...(a?.facesWas || b?.facesWas ? { facesWas: { ...a?.facesWas, ...b?.facesWas } } : {}),
  };
  return Object.keys(merged).length > 0 ? merged : undefined;
}

function remapDrawingBodyKey(doc: StudioDoc, remapKey: (key: string) => string): StudioDoc['drawing'] {
  const drawing = doc.drawing;
  if (!drawing) return undefined;
  let changed = false;
  const mapCom = <T extends { bodyKey: string }>(list: readonly T[] | undefined): T[] | undefined => {
    if (!list) return undefined;
    let listChanged = false;
    const next = list.map(item => {
      const mapped = remapKey(item.bodyKey);
      if (mapped === item.bodyKey) return item;
      listChanged = true;
      changed = true;
      return { ...item, bodyKey: mapped };
    });
    return listChanged ? next : undefined;
  };
  const nextCom = mapCom(drawing.centerOfMass);
  if (!changed) return drawing;
  return {
    ...drawing,
    ...(nextCom ? { centerOfMass: nextCom } : {}),
  };
}

/**
 * Capture the selected body's evaluated B-rep into one standalone `base-feature` node and remove its
 * body-only upstream history cleanly in a single document transition.
 */
export function applyRemoveHistory(doc: StudioDoc, bodies: readonly BodyResult[], bodyIndex: number): StudioDoc {
  const body = bodies[bodyIndex];
  if (!body) throw refusal('NO_BODY', 'Select one body to remove its history.');
  const targetRef = refOf(body);
  const analysis = analyzeRemoveHistory(doc, targetRef, body.family);
  if (!analysis.ok) throw refusal(analysis.code, analysis.reason, analysis.blockers ? { blockers: analysis.blockers } : undefined);

  const snapshot = snapshotOf(doc);
  const output = snapshot.outputs.find(o => bodyKeyOf(o.id, doc.nodes) === body.key);
  if (!output) throw refusal('BAD_REFERENCE', `Could not resolve evaluated B-rep for body ${body.key}.`);
  if (output.brep.faces.some(isFacetFace)) {
    throw refusal('REMOVE_HISTORY_UNSUPPORTED', 'Remove History requires an exact B-rep body. Convert faceted mesh bodies to B-Rep first.');
  }
  const capturedBrep: Brep = structuredClone(output.brep);
  const validity = checkBrep(capturedBrep, { strict: true });
  if (!validity.valid) {
    throw refusal('REMOVE_HISTORY_INVALID', `Cannot freeze body ${body.key}: current B-rep is invalid (${validity.issues.join('; ')}).`);
  }

  const oldBodyKey = body.key;
  const oldLookKey = lookKey(doc.nodes, body);
  const oldLook = mergeLooks(doc.bodies?.[oldLookKey], oldLookKey === oldBodyKey ? undefined : doc.bodies?.[oldBodyKey]);
  const serial = nextSerial(doc);
  const baseId = `n${serial}`;
  const newBodyKey = `b${serial}`;
  const rootRef = bodyLookRef(doc.nodes, targetRef);
  const rootNode = doc.nodes[rootRef.node];
  const frozenName = oldLook?.name?.trim()
    || featureLabel(rootNode ?? doc.nodes[targetRef.node], rootNode ? rootRef.node : targetRef.node, doc.nodes);

  const baseNode: ModelNode & { id: string } = {
    id: baseId,
    kind: 'base-feature',
    name: frozenName,
    brep: capturedBrep,
    units: capturedBrep.lengthUnit,
  };

  // Preserve topological ordering of surviving nodes while replacing `targetRef.node` in place.
  const indexMap = new Map<number, number>();
  const keptOldIndices: number[] = [];
  let newBaseIndex = -1;
  let cursor = 0;
  for (let i = 0; i < doc.nodes.length; i++) {
    if (i === targetRef.node) {
      indexMap.set(i, cursor);
      newBaseIndex = cursor;
      keptOldIndices.push(i);
      cursor++;
    } else if (analysis.toRemove.has(i)) {
      indexMap.set(i, -1);
    } else {
      indexMap.set(i, cursor);
      keptOldIndices.push(i);
      cursor++;
    }
  }

  const mapIndex = (oldIndex: number): number => {
    const mapped = indexMap.get(oldIndex);
    if (mapped === undefined || mapped < 0) {
      throw refusal('REMOVE_HISTORY_DEPENDENCY', `Internal error: surviving feature references removed node ${oldIndex}.`);
    }
    return mapped;
  };

  const newNodes: ModelNode[] = keptOldIndices.map(oldIndex =>
    oldIndex === targetRef.node ? baseNode : renumber(doc.nodes[oldIndex], mapIndex));

  const newOutputs: Record<string, BodyRef> = {};
  const survivingLookKeys = new Set<string>();
  const survivingBodyKeys = new Set<string>();
  for (const ref of leafBodies(newNodes)) {
    const k = bodyKeyFor(newNodes, ref.node, ref.side);
    newOutputs[k] = ref;
    survivingBodyKeys.add(k);
    survivingLookKeys.add(bodyKey(bodyLookRef(newNodes, ref), newNodes));
  }

  // Rebind body look / material / face colors cleanly onto `newBodyKey`.
  let nextBodies: Record<string, BodyLook> | undefined;
  if (doc.bodies || oldLook) {
    const out: Record<string, BodyLook> = {};
    for (const [k, v] of Object.entries(doc.bodies ?? {})) {
      if ((k === oldLookKey || k === oldBodyKey) && !survivingLookKeys.has(k) && !survivingBodyKeys.has(k)) continue;
      out[k] = v;
    }
    if (oldLook) out[newBodyKey] = oldLook;
    nextBodies = Object.keys(out).length ? out : undefined;
  }

  // Preserve studio render appearances and keyframe animation tracks bound to this body.
  let nextRender = doc.render;
  if (doc.render) {
    const oldAppearance = doc.render.appearances?.[oldBodyKey] ?? doc.render.appearances?.[oldLookKey];
    const nextAppearances: Record<string, Appearance> = { ...(doc.render.appearances ?? {}) };
    if (!survivingBodyKeys.has(oldBodyKey) && !survivingLookKeys.has(oldBodyKey)) delete nextAppearances[oldBodyKey];
    if (!survivingBodyKeys.has(oldLookKey) && !survivingLookKeys.has(oldLookKey)) delete nextAppearances[oldLookKey];
    if (oldAppearance) nextAppearances[newBodyKey] = oldAppearance;
    let nextAnimation = doc.render.animation;
    if (nextAnimation?.tracks) {
      const tracks: RenderSettings['animation']['tracks'] = {};
      for (const [k, keys] of Object.entries(nextAnimation.tracks)) {
        const mapped = k === oldBodyKey || (k === oldLookKey && !survivingBodyKeys.has(oldLookKey) && !survivingLookKeys.has(oldLookKey))
          ? newBodyKey
          : k;
        tracks[mapped] = keys;
      }
      nextAnimation = { ...nextAnimation, tracks };
    }
    nextRender = {
      ...doc.render,
      appearances: nextAppearances,
      ...(nextAnimation ? { animation: nextAnimation } : {}),
    };
  }

  // Rebind driven dimensions targeting the frozen body after validating preserved entity names.
  let nextDrivenDimensions = doc.drivenDimensions;
  if (doc.drivenDimensions) {
    const faceNames = new Set(capturedBrep.faces.map(f => f.name).filter((n): n is string => Boolean(n)));
    const edgeNames = new Set(capturedBrep.edges.map(e => e.name).filter((n): n is string => Boolean(n)));
    const rebound: NonNullable<StudioDoc['drivenDimensions']> = {};
    const mapBodyRef = (ref: BodyRef, name: string, entityKind: 'face' | 'edge', entityName: string): BodyRef => {
      if (ref.node === targetRef.node && ref.side === targetRef.side) {
        const set = entityKind === 'face' ? faceNames : edgeNames;
        if (!set.has(entityName)) {
          throw refusal('REMOVE_HISTORY_DEPENDENCY', `Driven dimension "${name}" references missing ${entityKind} "${entityName}" on the frozen body.`);
        }
        return { node: newBaseIndex, side: 'solid' };
      }
      return { ...ref, node: mapIndex(ref.node) };
    };
    for (const [name, spec] of Object.entries(doc.drivenDimensions)) {
      rebound[name] = spec.kind === 'face-distance'
        ? {
          ...spec,
          a: { ...spec.a, body: mapBodyRef(spec.a.body, name, 'face', spec.a.face) },
          b: { ...spec.b, body: mapBodyRef(spec.b.body, name, 'face', spec.b.face) },
        }
        : {
          ...spec,
          target: { ...spec.target, body: mapBodyRef(spec.target.body, name, 'edge', spec.target.edge) },
        };
    }
    nextDrivenDimensions = rebound;
  }

  const nextDrawing = remapDrawingBodyKey(doc, key =>
    key === oldBodyKey || (key === oldLookKey && !survivingBodyKeys.has(oldLookKey) && !survivingLookKeys.has(oldLookKey))
      ? newBodyKey
      : key);

  const nextDoc: StudioDoc = {
    ...doc,
    nodes: newNodes,
    outputs: newOutputs,
    nextId: serial + 1,
  };
  if (nextBodies !== undefined) nextDoc.bodies = nextBodies;
  else delete nextDoc.bodies;
  if (nextRender !== undefined) nextDoc.render = nextRender;
  if (nextDrivenDimensions !== undefined) nextDoc.drivenDimensions = nextDrivenDimensions;
  if (nextDrawing !== undefined) nextDoc.drawing = nextDrawing;
  return nextDoc;
}

export const REMOVE_HISTORY_ID = 'remove-history' as const;

export const removeHistoryCommand: Command = {
  id: REMOVE_HISTORY_ID,
  label: 'Remove History',
  icon: 'cad-remove-history',
  hint: 'Freeze the selected body into a standalone base feature and collapse its upstream history in one undo step',
  group: 'modify',
  keywords: 'remove history freeze collapse flatten base feature brep direct edit',
  available: ctx => {
    const body = oneBody(ctx);
    if (!body) return no('Select one body to remove its history.');
    const targetRef = refOf(body);
    const analysis = analyzeRemoveHistory(ctx.doc, targetRef, body.family);
    return analysis.ok ? ok : no(analysis.reason);
  },
  build: ctx => {
    const body = oneBody(ctx);
    if (!body) throw refusal('NO_BODY', 'Select one body to remove its history.');
    const bodyIndex = ctx.bodies.findIndex(b => b.key === body.key);
    if (bodyIndex < 0) throw refusal('NO_BODY', 'Select one current body to remove its history.');
    return applyRemoveHistory(ctx.doc, ctx.bodies, bodyIndex);
  },
};
