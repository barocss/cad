// Remove History: freeze a body's evaluated B-rep into one standalone base-feature node in a single undo step.
import { checkBrep, isFacetFace, type Brep } from '@barocss/cad';
import { bodyKeyFor, bodyNodeOf, featureId, nextSerial, nodeIndexOf, nodesOfName } from '../doc/ids';
import { bodyKey, leafBodies, parentsOf } from '../doc/graph';
import { featureLabel } from '../doc/labels';
import { bodyLookRef, lookKey } from '../doc/lookKey';
import type { BodyLook, BodyRef, ModelNode } from '../doc/nodeTypes';
import type { Appearance, RenderSettings } from '../doc/renderTypes';
import { renumber } from '../doc/renumber';
import { isConstructionPlaneNode, isSketchNode, isSolidNode, type StudioDoc } from '../doc/types';
import type { Query, Requirement } from '../doc/domainTypes';
import { attachedCanvasPlaneError, findAttachedCanvasPlanes, remapDocCanvasPlaneRefs } from '../engine/canvases';
import { snapshotOf, type BodyResult } from '../engine/evaluate';
import { bodyKeyOf } from '../engine/part';
import { refusal } from '../engine/refusal';
import { isObj, isVec3 } from '../util/guards';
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
  if ((node.kind === 'replace-face' && node.target) || node.kind === 'face-end-extrude' || (node.kind === 'offset-face' && node.target)) {
    out.add(node.target.body.node);
    addId(node.target.feature);
  }
  if (node.kind === 'replace-face' && node.sheet) {
    out.add(node.sheet.node);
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

type RebindResult<T> = { ok: true; value: T; changed: boolean } | { ok: false; reason: string };

interface RequirementRebindContext {
  readonly doc: StudioDoc;
  readonly targetRef: BodyRef;
  readonly oldBodyKey: string;
  readonly oldLookKey: string;
  readonly newBodyKey: string;
  readonly frozenName: string;
  readonly toRemove: ReadonlySet<number>;
  readonly removedIds: ReadonlySet<string>;
  readonly removedBodyKeys: ReadonlySet<string>;
  readonly survivingBodyKeys: ReadonlySet<string>;
  readonly mapIndex: (oldIndex: number) => number;
}

const PREDICATE_NUMERIC_KEYS = ['value', 'tol', 'min', 'max'] as const;

const REMOVE_HISTORY_BODY_NOT_FOUND: RemoveHistoryAnalysis = {
  ok: false,
  code: 'BAD_REFERENCE',
  title: 'Body not found',
  reason: 'The selected body does not point to an active feature.',
};
const REMOVE_HISTORY_CONVERT_MESH: RemoveHistoryAnalysis = {
  ok: false,
  code: 'REMOVE_HISTORY_UNSUPPORTED',
  title: 'Convert mesh to B-Rep first',
  reason: 'Remove History requires an exact B-rep body. Convert faceted mesh bodies to B-Rep first.',
};
const REMOVE_HISTORY_BODY_CONSUMED: RemoveHistoryAnalysis = {
  ok: false,
  code: 'BAD_REFERENCE',
  title: 'Body is consumed',
  reason: 'Select a visible final body to remove its history.',
};
const REMOVE_HISTORY_ALREADY_BASE: RemoveHistoryAnalysis = {
  ok: false,
  code: 'REMOVE_HISTORY_ALREADY_BASE',
  title: 'Already a base feature',
  reason: 'This body is already a frozen base feature with no upstream history.',
};
const NO_ACTIVE_BODY_FOR_FEATURE = { ok: false as const, reason: 'This feature does not belong to an active solid body.' };
const MULTIPLE_BODIES_FOR_FEATURE = {
  ok: false as const,
  reason: 'Multiple surviving bodies depend on this feature. Select one body directly to remove its history.',
};
const EVALUATE_BODY_FIRST = { ok: false as const, reason: 'Evaluate the body first before removing history.' };

const STABILITY_CHECK_KEYS = new Set(['kind', 'minMarginMm', 'datumZ', 'includeInstances']);
const PREDICATE_KEYS = new Set(['op', 'query', 'value', 'tol', 'min', 'max', 'unit']);
const BETWEEN_KEYS = new Set(['between']);
const FEATURE_SELECTOR_KEYS = new Set(['feature', 'role', 'on', 'all']);
const NORMAL_SELECTOR_KEYS = new Set(['normal', 'pick', 'on', 'all']);

const QUERY_ALLOWED_KEYS: Readonly<Record<Query['fn'], ReadonlySet<string>>> = {
  bbox: new Set(['fn', 'axis', 'body']),
  volume: new Set(['fn', 'body']),
  mass: new Set(['fn', 'body']),
  count_solids: new Set(['fn']),
  count_faces_of_kind: new Set(['fn', 'kind', 'body']),
  distance_between: new Set(['fn', 'a', 'b']),
  radius: new Set(['fn', 'face']),
  hole_diameter: new Set(['fn', 'face']),
  radial_wall: new Set(['fn', 'a', 'b']),
  planar_wall: new Set(['fn', 'a', 'b']),
  min_wall: new Set(['fn', 'body']),
  draft_min: new Set(['fn', 'body', 'pull']),
  clearance: new Set(['fn', 'a', 'b']),
  gear_center_distance: new Set(['fn', 'a', 'b']),
  gear_backlash: new Set(['fn', 'a', 'b']),
  gear_contact_ratio: new Set(['fn', 'a', 'b']),
  gear_clearance: new Set(['fn', 'a', 'b']),
  library_check: new Set(['fn', 'feature', 'check']),
  hole_alignment: new Set(['fn', 'board', 'features']),
  overhang_area: new Set(['fn', 'body', 'direction']),
  print_rule: new Set(['fn', 'rule', 'direction']),
  subd_deviation: new Set(['fn', 'body', 'at']),
  keepout: new Set(['fn', 'keepout', 'body']),
  datum_distance: new Set(['fn', 'datum', 'face']),
  stability: new Set(['fn', 'minMarginMm', 'datumZ', 'includeInstances']),
  fea_safety_factor: new Set(['fn', 'body']),
  dfm_score: new Set(['fn', 'body']),
  unit_cost: new Set(['fn', 'body', 'quantity']),
  max_temp: new Set(['fn', 'body']),
  strain_energy: new Set(['fn', 'body']),
};

function unexpectedKey(obj: Record<string, unknown>, allowed: ReadonlySet<string>): string | null {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return key;
  }
  return null;
}

function failReq(reqId: string, detail: string): { ok: false; reason: string } {
  return { ok: false, reason: `Requirement "${reqId}" ${detail}` };
}

function isNonEmptyTrimmedString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.trim() === value;
}

function rebindBodyKeyOperand(rawKey: unknown, reqId: string, ctx: RequirementRebindContext): RebindResult<string> {
  if (!isNonEmptyTrimmedString(rawKey)) {
    return failReq(reqId, `has an invalid body reference ${JSON.stringify(rawKey)} and cannot safely rebind across Remove History.`);
  }
  if (rawKey === ctx.oldBodyKey) {
    return { ok: true, value: ctx.newBodyKey, changed: true };
  }
  if (rawKey === ctx.newBodyKey) {
    return failReq(reqId, `already references target body key "${ctx.newBodyKey}" and cannot safely rebind across Remove History.`);
  }
  if (rawKey === ctx.oldLookKey) {
    return failReq(reqId, `references collapsed root key "${rawKey}" instead of body "${ctx.oldBodyKey}" and cannot safely rebind across Remove History.`);
  }
  if (ctx.removedBodyKeys.has(rawKey)) {
    return failReq(reqId, `references body "${rawKey}" on a collapsed feature and cannot safely rebind across Remove History.`);
  }
  const nodeRef = bodyNodeOf(ctx.doc.nodes, rawKey);
  if (nodeRef && (ctx.toRemove.has(nodeRef.node) || nodeRef.node === ctx.targetRef.node)) {
    return failReq(reqId, `references body "${rawKey}" on collapsed feature ${featureId(ctx.doc.nodes, nodeRef.node)} and cannot safely rebind across Remove History.`);
  }
  if (/^b0\d+/.test(rawKey)) {
    return failReq(reqId, `uses non-canonical body key "${rawKey}" and cannot safely rebind across Remove History.`);
  }
  if (!ctx.survivingBodyKeys.has(rawKey) && rawKey === ctx.frozenName) {
    return failReq(reqId, `references body name "${rawKey}" instead of a canonical body key and cannot safely rebind across Remove History.`);
  }
  if (!ctx.survivingBodyKeys.has(rawKey) && !/^(?:b(?:0|[1-9]\d*)(?:_.+)?|bead_.+)$/.test(rawKey)) {
    return failReq(reqId, `uses non-canonical body reference "${rawKey}" and cannot safely rebind across Remove History.`);
  }
  return { ok: true, value: rawKey, changed: false };
}

function rebindFaceSelector(
  sel: unknown,
  reqId: string,
  ctx: RequirementRebindContext,
  allowEdge: boolean,
): RebindResult<unknown> {
  if (typeof sel === 'string') {
    if (!sel.trim()) {
      return failReq(reqId, 'has an empty face or edge reference and cannot safely rebind across Remove History.');
    }
    if (sel === ctx.oldBodyKey || sel === ctx.oldLookKey) {
      return failReq(reqId, `references body key "${sel}" where a face or edge name is required and cannot safely rebind across Remove History.`);
    }
    return { ok: true, value: sel, changed: false };
  }
  if (!isObj(sel)) {
    return failReq(reqId, `uses an unsupported selector ${JSON.stringify(sel)} and cannot safely rebind across Remove History.`);
  }
  if ('between' in sel) {
    if (!allowEdge) {
      return failReq(reqId, 'uses an edge selector where a face is required and cannot safely rebind across Remove History.');
    }
    const extra = unexpectedKey(sel, BETWEEN_KEYS);
    if (extra) return failReq(reqId, `has unexpected edge-selector field "${extra}" and cannot safely rebind across Remove History.`);
    if (!Array.isArray(sel.between) || sel.between.length !== 2) {
      return failReq(reqId, 'has a malformed "between" selector and cannot safely rebind across Remove History.');
    }
    const first = rebindFaceSelector(sel.between[0], reqId, ctx, false);
    if (!first.ok) return first;
    const second = rebindFaceSelector(sel.between[1], reqId, ctx, false);
    if (!second.ok) return second;
    if (!first.changed && !second.changed) return { ok: true, value: sel, changed: false };
    return { ok: true, value: { between: [first.value, second.value] }, changed: true };
  }
  if ('feature' in sel) {
    if ('normal' in sel) {
      return failReq(reqId, 'combines feature and normal selectors ambiguously and cannot safely rebind across Remove History.');
    }
    const extra = unexpectedKey(sel, FEATURE_SELECTOR_KEYS);
    if (extra) return failReq(reqId, `has unexpected selector field "${extra}" and cannot safely rebind across Remove History.`);
    if (typeof sel.role !== 'string' || !sel.role.trim()) {
      return failReq(reqId, 'has a feature selector without a valid role and cannot safely rebind across Remove History.');
    }
    if (sel.all !== undefined && typeof sel.all !== 'boolean') {
      return failReq(reqId, 'has a non-boolean "all" selector flag and cannot safely rebind across Remove History.');
    }
    let nextFeature: number | string;
    if (typeof sel.feature === 'number') {
      if (!Number.isInteger(sel.feature) || sel.feature < 0 || sel.feature >= ctx.doc.nodes.length) {
        return failReq(reqId, `selects out-of-range feature index ${String(sel.feature)} and cannot safely rebind across Remove History.`);
      }
      if (ctx.toRemove.has(sel.feature)) {
        return failReq(reqId, `selects collapsed feature ${featureId(ctx.doc.nodes, sel.feature)} and cannot safely rebind across Remove History.`);
      }
      nextFeature = ctx.mapIndex(sel.feature);
    } else if (isNonEmptyTrimmedString(sel.feature)) {
      const idx = nodeIndexOf(ctx.doc.nodes, sel.feature);
      if (idx < 0 || ctx.toRemove.has(idx)) {
        return failReq(reqId, `selects ${idx < 0 ? 'missing' : 'collapsed'} feature "${sel.feature}" and cannot safely rebind across Remove History.`);
      }
      nextFeature = sel.feature;
    } else {
      return failReq(reqId, 'has an invalid feature selector and cannot safely rebind across Remove History.');
    }
    if (sel.on !== undefined) {
      const onRes = rebindBodyKeyOperand(sel.on, reqId, ctx);
      if (!onRes.ok) return onRes;
      if (onRes.changed) {
        return failReq(reqId, `pairs non-collapsed feature "${String(sel.feature)}" with frozen body "${ctx.oldBodyKey}" and cannot safely rebind across Remove History.`);
      }
    }
    if (nextFeature !== sel.feature) {
      return { ok: true, value: { ...sel, feature: nextFeature }, changed: true };
    }
    return { ok: true, value: sel, changed: false };
  }
  if ('normal' in sel) {
    const extra = unexpectedKey(sel, NORMAL_SELECTOR_KEYS);
    if (extra) return failReq(reqId, `has unexpected selector field "${extra}" and cannot safely rebind across Remove History.`);
    if (!isVec3(sel.normal) || Math.hypot(sel.normal[0], sel.normal[1], sel.normal[2]) <= 0) {
      return failReq(reqId, 'has an invalid normal vector and cannot safely rebind across Remove History.');
    }
    if (sel.pick !== undefined && sel.pick !== 'max' && sel.pick !== 'min') {
      return failReq(reqId, `has invalid selector pick "${String(sel.pick)}" and cannot safely rebind across Remove History.`);
    }
    if (sel.all !== undefined && typeof sel.all !== 'boolean') {
      return failReq(reqId, 'has a non-boolean "all" selector flag and cannot safely rebind across Remove History.');
    }
    if (sel.on !== undefined) {
      const onRes = rebindBodyKeyOperand(sel.on, reqId, ctx);
      if (!onRes.ok) return onRes;
      if (onRes.changed) {
        return { ok: true, value: { ...sel, on: onRes.value }, changed: true };
      }
    }
    return { ok: true, value: sel, changed: false };
  }
  return failReq(reqId, 'uses an unrecognized selector and cannot safely rebind across Remove History.');
}

function rebindQuery(rawQuery: Record<string, unknown>, reqId: string, ctx: RequirementRebindContext): RebindResult<Query> {
  const fn = rawQuery.fn;
  if (typeof fn !== 'string' || !Object.hasOwn(QUERY_ALLOWED_KEYS, fn)) {
    return failReq(reqId, `uses unrecognized query "${String(fn)}" and cannot safely rebind across Remove History.`);
  }
  const typedFn = fn as Query['fn'];
  const extra = unexpectedKey(rawQuery, QUERY_ALLOWED_KEYS[typedFn]);
  if (extra) {
    return failReq(reqId, `has unexpected ${typedFn} field "${extra}" and cannot safely rebind across Remove History.`);
  }

  const rebindOptionalBody = (): RebindResult<Query> => {
    if (rawQuery.body === undefined) return { ok: true, value: rawQuery as unknown as Query, changed: false };
    const bodyRes = rebindBodyKeyOperand(rawQuery.body, reqId, ctx);
    if (!bodyRes.ok) return bodyRes;
    return bodyRes.changed
      ? { ok: true, value: { ...rawQuery, body: bodyRes.value } as unknown as Query, changed: true }
      : { ok: true, value: rawQuery as unknown as Query, changed: false };
  };

  switch (typedFn) {
    case 'bbox':
      if (rawQuery.axis !== 'x' && rawQuery.axis !== 'y' && rawQuery.axis !== 'z') {
        return failReq(reqId, `has invalid bbox axis "${String(rawQuery.axis)}" and cannot safely rebind across Remove History.`);
      }
      return rebindOptionalBody();
    case 'volume':
    case 'mass':
    case 'min_wall':
    case 'fea_safety_factor':
    case 'dfm_score':
    case 'unit_cost':
    case 'max_temp':
    case 'strain_energy':
      return rebindOptionalBody();
    case 'count_faces_of_kind':
      if (rawQuery.kind !== 'plane' && rawQuery.kind !== 'curved') {
        return failReq(reqId, `has invalid face kind "${String(rawQuery.kind)}" and cannot safely rebind across Remove History.`);
      }
      return rebindOptionalBody();
    case 'draft_min':
      if (rawQuery.pull !== undefined && !isVec3(rawQuery.pull)) {
        return failReq(reqId, 'has an invalid draft pull direction and cannot safely rebind across Remove History.');
      }
      return rebindOptionalBody();
    case 'overhang_area':
      if (rawQuery.direction !== undefined && !isVec3(rawQuery.direction)) {
        return failReq(reqId, 'has an invalid overhang direction and cannot safely rebind across Remove History.');
      }
      return rebindOptionalBody();
    case 'keepout':
      if (!isNonEmptyTrimmedString(rawQuery.keepout)) {
        return failReq(reqId, 'has an invalid keepout id and cannot safely rebind across Remove History.');
      }
      return rebindOptionalBody();
    case 'subd_deviation': {
      if (rawQuery.at !== undefined && rawQuery.at !== 'all' && rawQuery.at !== 'crease') {
        return failReq(reqId, `has invalid subd_deviation scope "${String(rawQuery.at)}" and cannot safely rebind across Remove History.`);
      }
      const targetHasSubd = [...ctx.toRemove].some(i => ctx.doc.nodes[i]?.kind === 'subd');
      const otherActiveSubd = ctx.doc.nodes.some((n, i) => !ctx.toRemove.has(i) && !n.suppressed && n.kind === 'subd');
      if (rawQuery.body === undefined) {
        if (targetHasSubd && !otherActiveSubd) {
          return failReq(reqId, 'measures SubD deviation on a body whose SubD metadata is removed by Remove History.');
        }
        return { ok: true, value: rawQuery as unknown as Query, changed: false };
      }
      const bodyRes = rebindBodyKeyOperand(rawQuery.body, reqId, ctx);
      if (!bodyRes.ok) return bodyRes;
      if (bodyRes.changed && targetHasSubd) {
        return failReq(reqId, 'measures SubD deviation on the frozen body whose SubD metadata is removed by Remove History.');
      }
      return bodyRes.changed
        ? { ok: true, value: { ...rawQuery, body: bodyRes.value } as unknown as Query, changed: true }
        : { ok: true, value: rawQuery as unknown as Query, changed: false };
    }
    case 'clearance': {
      const aRes = rebindBodyKeyOperand(rawQuery.a, reqId, ctx);
      if (!aRes.ok) return aRes;
      const bRes = rebindBodyKeyOperand(rawQuery.b, reqId, ctx);
      if (!bRes.ok) return bRes;
      if (!aRes.changed && !bRes.changed) return { ok: true, value: rawQuery as unknown as Query, changed: false };
      return { ok: true, value: { ...rawQuery, a: aRes.value, b: bRes.value } as unknown as Query, changed: true };
    }
    case 'distance_between': {
      const aRes = rebindFaceSelector(rawQuery.a, reqId, ctx, true);
      if (!aRes.ok) return aRes;
      const bRes = rebindFaceSelector(rawQuery.b, reqId, ctx, true);
      if (!bRes.ok) return bRes;
      if (!aRes.changed && !bRes.changed) return { ok: true, value: rawQuery as unknown as Query, changed: false };
      return { ok: true, value: { ...rawQuery, a: aRes.value, b: bRes.value } as unknown as Query, changed: true };
    }
    case 'radius':
    case 'hole_diameter': {
      const faceRes = rebindFaceSelector(rawQuery.face, reqId, ctx, false);
      if (!faceRes.ok) return faceRes;
      if (!faceRes.changed) return { ok: true, value: rawQuery as unknown as Query, changed: false };
      return { ok: true, value: { ...rawQuery, face: faceRes.value } as unknown as Query, changed: true };
    }
    case 'datum_distance': {
      if (!isNonEmptyTrimmedString(rawQuery.datum)) {
        return failReq(reqId, 'has an invalid datum id and cannot safely rebind across Remove History.');
      }
      const faceRes = rebindFaceSelector(rawQuery.face, reqId, ctx, false);
      if (!faceRes.ok) return faceRes;
      if (!faceRes.changed) return { ok: true, value: rawQuery as unknown as Query, changed: false };
      return { ok: true, value: { ...rawQuery, face: faceRes.value } as unknown as Query, changed: true };
    }
    case 'radial_wall':
    case 'planar_wall': {
      if (!isNonEmptyTrimmedString(rawQuery.a) || !isNonEmptyTrimmedString(rawQuery.b) || rawQuery.a === rawQuery.b) {
        return failReq(reqId, `has invalid ${typedFn} face operands and cannot safely rebind across Remove History.`);
      }
      const touchesRemoved = nodesOfName(ctx.doc.nodes, rawQuery.a).some(i => ctx.toRemove.has(i))
        || nodesOfName(ctx.doc.nodes, rawQuery.b).some(i => ctx.toRemove.has(i));
      if (touchesRemoved) {
        return failReq(reqId, `checks ${typedFn} on collapsed feature faces, which cannot be evaluated on a base feature.`);
      }
      return { ok: true, value: rawQuery as unknown as Query, changed: false };
    }
    case 'gear_center_distance':
    case 'gear_backlash':
    case 'gear_contact_ratio':
    case 'gear_clearance': {
      if (!isNonEmptyTrimmedString(rawQuery.a) || !isNonEmptyTrimmedString(rawQuery.b)) {
        return failReq(reqId, `has invalid ${typedFn} gear operands and cannot safely rebind across Remove History.`);
      }
      for (const gearId of [rawQuery.a, rawQuery.b]) {
        const idx = nodeIndexOf(ctx.doc.nodes, gearId);
        if (ctx.removedIds.has(gearId) || (idx >= 0 && ctx.toRemove.has(idx)) || gearId === ctx.oldBodyKey || gearId === ctx.oldLookKey) {
          return failReq(reqId, `references collapsed gear feature "${gearId}" and cannot safely rebind across Remove History.`);
        }
      }
      return { ok: true, value: rawQuery as unknown as Query, changed: false };
    }
    case 'library_check': {
      if (!isNonEmptyTrimmedString(rawQuery.feature) || !isNonEmptyTrimmedString(rawQuery.check)) {
        return failReq(reqId, 'has invalid library_check operands and cannot safely rebind across Remove History.');
      }
      const idx = nodeIndexOf(ctx.doc.nodes, rawQuery.feature);
      if (ctx.removedIds.has(rawQuery.feature) || (idx >= 0 && ctx.toRemove.has(idx)) || rawQuery.feature === ctx.oldBodyKey || rawQuery.feature === ctx.oldLookKey) {
        return failReq(reqId, `references collapsed library feature "${rawQuery.feature}" and cannot safely rebind across Remove History.`);
      }
      return { ok: true, value: rawQuery as unknown as Query, changed: false };
    }
    case 'hole_alignment': {
      if (!isNonEmptyTrimmedString(rawQuery.board)) {
        return failReq(reqId, 'has an invalid board target for hole_alignment and cannot safely rebind across Remove History.');
      }
      if ((rawQuery.board === ctx.oldBodyKey || rawQuery.board === ctx.oldLookKey)
        && !ctx.doc.instances?.some(inst => inst.id === rawQuery.board)) {
        return failReq(reqId, `uses body key "${rawQuery.board}" as a hole_alignment board and cannot safely rebind across Remove History.`);
      }
      if (rawQuery.features !== undefined) {
        if (!Array.isArray(rawQuery.features) || rawQuery.features.some(id => !isNonEmptyTrimmedString(id))) {
          return failReq(reqId, 'has invalid feature IDs in hole_alignment and cannot safely rebind across Remove History.');
        }
        for (const fid of rawQuery.features) {
          const idx = nodeIndexOf(ctx.doc.nodes, fid);
          if (ctx.removedIds.has(fid) || (idx >= 0 && ctx.toRemove.has(idx))) {
            return failReq(reqId, `references collapsed standoff feature "${fid}" and cannot safely rebind across Remove History.`);
          }
        }
      } else {
        for (const i of ctx.toRemove) {
          const node = ctx.doc.nodes[i];
          if (node?.kind === 'library' && !node.suppressed && node.placement
            && node.interfaces.some(itf => itf.id === 'screw' || itf.role === 'pcb-mount')) {
            return failReq(reqId, `depends on collapsed library feature ${featureId(ctx.doc.nodes, i)} for hole_alignment and cannot safely rebind across Remove History.`);
          }
        }
      }
      return { ok: true, value: rawQuery as unknown as Query, changed: false };
    }
    case 'count_solids':
      return { ok: true, value: rawQuery as unknown as Query, changed: false };
    case 'print_rule':
      if (!isNonEmptyTrimmedString(rawQuery.rule)) {
        return failReq(reqId, 'has an invalid print_rule name and cannot safely rebind across Remove History.');
      }
      if (rawQuery.direction !== undefined && !isVec3(rawQuery.direction)) {
        return failReq(reqId, 'has an invalid print_rule direction and cannot safely rebind across Remove History.');
      }
      return { ok: true, value: rawQuery as unknown as Query, changed: false };
    case 'stability':
      if ((rawQuery.minMarginMm !== undefined && (typeof rawQuery.minMarginMm !== 'number' || !Number.isFinite(rawQuery.minMarginMm)))
        || (rawQuery.datumZ !== undefined && (typeof rawQuery.datumZ !== 'number' || !Number.isFinite(rawQuery.datumZ)))
        || (rawQuery.includeInstances !== undefined && typeof rawQuery.includeInstances !== 'boolean')) {
        return failReq(reqId, 'has invalid stability parameters and cannot safely rebind across Remove History.');
      }
      return { ok: true, value: rawQuery as unknown as Query, changed: false };
  }
}

function rebindRequirements(
  doc: StudioDoc,
  params: Omit<RequirementRebindContext, 'doc' | 'removedIds' | 'removedBodyKeys'>,
): { ok: true; requirements: Requirement[] | undefined } | { ok: false; reason: string } {
  if (doc.requirements === undefined) return { ok: true, requirements: undefined };
  if (!Array.isArray(doc.requirements)) {
    return { ok: false, reason: 'Document requirements list is invalid and cannot be preserved across Remove History.' };
  }
  const removedIds = new Set<string>();
  const removedBodyKeys = new Set<string>();
  for (const idx of params.toRemove) {
    removedIds.add(featureId(doc.nodes, idx));
    if (idx !== params.targetRef.node) {
      removedBodyKeys.add(bodyKeyFor(doc.nodes, idx));
    }
  }
  const ctx: RequirementRebindContext = { ...params, doc, removedIds, removedBodyKeys };
  const seenIds = new Set<string>();
  let anyChanged = false;
  const nextRequirements: Requirement[] = [];

  for (let i = 0; i < doc.requirements.length; i++) {
    const rawReq = doc.requirements[i] as unknown;
    const reqLabel = isObj(rawReq) && typeof rawReq.id === 'string' && rawReq.id.trim() ? rawReq.id : `requirements[${i}]`;
    if (!isObj(rawReq) || !isNonEmptyTrimmedString(rawReq.id) || typeof rawReq.source !== 'string' || typeof rawReq.hard !== 'boolean') {
      return failReq(reqLabel, 'is malformed and cannot safely rebind across Remove History.');
    }
    if (seenIds.has(rawReq.id)) {
      return failReq(rawReq.id, 'is duplicated and cannot safely rebind across Remove History.');
    }
    seenIds.add(rawReq.id);
    if (rawReq.invariant === true && (typeof rawReq.invariant_reason !== 'string' || !rawReq.invariant_reason)) {
      return failReq(rawReq.id, 'is missing invariant_reason and cannot safely rebind across Remove History.');
    }
    const rawCheck = rawReq.check;
    if (!isObj(rawCheck)) {
      return failReq(rawReq.id, 'has a malformed check and cannot safely rebind across Remove History.');
    }
    if ('kind' in rawCheck) {
      const extra = unexpectedKey(rawCheck, STABILITY_CHECK_KEYS);
      if (rawCheck.kind !== 'stability' || extra
        || (rawCheck.minMarginMm !== undefined && (typeof rawCheck.minMarginMm !== 'number' || !Number.isFinite(rawCheck.minMarginMm)))
        || (rawCheck.datumZ !== undefined && (typeof rawCheck.datumZ !== 'number' || !Number.isFinite(rawCheck.datumZ)))
        || (rawCheck.includeInstances !== undefined && typeof rawCheck.includeInstances !== 'boolean')) {
        return failReq(rawReq.id, 'has an unsupported check kind or parameter and cannot safely rebind across Remove History.');
      }
      nextRequirements.push(rawReq as unknown as Requirement);
      continue;
    }
    const extraPred = unexpectedKey(rawCheck, PREDICATE_KEYS);
    if (extraPred) {
      return failReq(rawReq.id, `has unexpected predicate field "${extraPred}" and cannot safely rebind across Remove History.`);
    }
    const op = rawCheck.op;
    if (op !== '==' && op !== '<=' && op !== '>=' && op !== 'between') {
      return failReq(rawReq.id, `has invalid predicate operator "${String(op)}" and cannot safely rebind across Remove History.`);
    }
    for (const k of PREDICATE_NUMERIC_KEYS) {
      const v = rawCheck[k];
      if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v))) {
        return failReq(rawReq.id, `has non-numeric "${k}" and cannot safely rebind across Remove History.`);
      }
    }
    if (op === 'between' ? rawCheck.min === undefined || rawCheck.max === undefined : rawCheck.value === undefined) {
      return failReq(rawReq.id, 'is missing its comparison limit and cannot safely rebind across Remove History.');
    }
    if (rawCheck.unit !== undefined && typeof rawCheck.unit !== 'string') {
      return failReq(rawReq.id, 'has a non-string unit and cannot safely rebind across Remove History.');
    }
    if (!isObj(rawCheck.query)) {
      return failReq(rawReq.id, 'has a malformed query and cannot safely rebind across Remove History.');
    }
    const queryRes = rebindQuery(rawCheck.query, rawReq.id, ctx);
    if (!queryRes.ok) return queryRes;
    if (queryRes.changed) {
      anyChanged = true;
      nextRequirements.push({
        ...(rawReq as unknown as Requirement),
        check: { ...(rawCheck as unknown as Extract<Requirement['check'], { query: Query }>), query: queryRes.value },
      });
    } else {
      nextRequirements.push(rawReq as unknown as Requirement);
    }
  }

  return { ok: true, requirements: anyChanged ? nextRequirements : doc.requirements };
}

function computeNodeIndexPlan(
  nodes: readonly ModelNode[],
  targetRef: BodyRef,
  toRemove: ReadonlySet<number>,
): {
  indexMap: Map<number, number>;
  keptOldIndices: number[];
  newBaseIndex: number;
  mapIndex: (oldIndex: number) => number;
} {
  // Preserve topological ordering of surviving nodes while replacing `targetRef.node` in place.
  const indexMap = new Map<number, number>();
  const keptOldIndices: number[] = [];
  let newBaseIndex = -1;
  let cursor = 0;
  for (let i = 0; i < nodes.length; i++) {
    if (i === targetRef.node) {
      indexMap.set(i, cursor);
      newBaseIndex = cursor;
      keptOldIndices.push(i);
      cursor++;
    } else if (toRemove.has(i)) {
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
  return { indexMap, keptOldIndices, newBaseIndex, mapIndex };
}

/**
 * Inspect whether removing history on `targetRef` is safe and identify body-only upstream nodes to collapse
 * versus shared upstream roots or blocking external dependencies.
 */
export function analyzeRemoveHistory(doc: StudioDoc, targetRef: BodyRef, targetFamily?: BodyResult['family']): RemoveHistoryAnalysis {
  const nodes = doc.nodes;
  const targetNode = nodes[targetRef.node];
  if (!targetNode || targetNode.suppressed) {
    return REMOVE_HISTORY_BODY_NOT_FOUND;
  }
  if (targetFamily === 'faceted' || targetNode.kind === 'mesh' || targetNode.kind === 'decimate') {
    return REMOVE_HISTORY_CONVERT_MESH;
  }
  const leaves = leafBodies(nodes);
  if (!leaves.some(l => l.node === targetRef.node && l.side === targetRef.side)) {
    return REMOVE_HISTORY_BODY_CONSUMED;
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
    return REMOVE_HISTORY_ALREADY_BASE;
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

  if (doc.requirements !== undefined) {
    const oldBodyKey = bodyKey(targetRef, nodes);
    const rootRef = bodyLookRef(nodes, targetRef);
    const oldLookKey = bodyKey(rootRef, nodes);
    const oldLook = mergeLooks(doc.bodies?.[oldLookKey], oldLookKey === oldBodyKey ? undefined : doc.bodies?.[oldBodyKey]);
    const rootNode = nodes[rootRef.node];
    const frozenName = oldLook?.name?.trim()
      || featureLabel(rootNode ?? targetNode, rootNode ? rootRef.node : targetRef.node, nodes);
    const newBodyKey = `b${nextSerial(doc)}`;
    const { mapIndex } = computeNodeIndexPlan(nodes, targetRef, toRemove);
    const survivingBodyKeys = new Set<string>([
      newBodyKey,
      ...leaves
        .filter(l => l.node !== targetRef.node || l.side !== targetRef.side)
        .map(l => bodyKeyFor(nodes, l.node, l.side)),
    ]);
    const reqPlan = rebindRequirements(doc, {
      targetRef,
      oldBodyKey,
      oldLookKey,
      newBodyKey,
      frozenName,
      toRemove,
      survivingBodyKeys,
      mapIndex,
    });
    if (!reqPlan.ok) {
      return {
        ok: false,
        code: 'REMOVE_HISTORY_DEPENDENCY',
        title: 'Cannot remove history: requirement dependency',
        reason: reqPlan.reason,
      };
    }
  }

  const canvasBlockers = findAttachedCanvasPlanes(doc, toRemove);
  if (canvasBlockers.length > 0) {
    return {
      ok: false,
      code: 'REMOVE_HISTORY_DEPENDENCY',
      title: 'Cannot remove history: reference canvas dependency',
      reason: attachedCanvasPlaneError(doc, toRemove)!,
      blockers: canvasBlockers.map(c => ({
        upstreamNode: c.planeRef,
        upstreamId: featureId(nodes, c.planeRef),
        upstreamLabel: c.planeLabel ?? featureLabel(nodes[c.planeRef], c.planeRef, nodes),
        reason: `Reference Canvas "${c.canvasName}" (${c.canvasId}) is attached to this construction plane.`,
      })),
    };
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
  if (matching.length === 0) return NO_ACTIVE_BODY_FOR_FEATURE;
  if (matching.length > 1) return MULTIPLE_BODIES_FOR_FEATURE;
  const target = matching[0];
  const bodyIndex = bodies.findIndex(b => b.ref?.node === target.node && b.ref?.side === target.side);
  if (bodyIndex < 0) return EVALUATE_BODY_FIRST;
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

  const { indexMap, keptOldIndices, newBaseIndex, mapIndex } = computeNodeIndexPlan(doc.nodes, targetRef, analysis.toRemove);

  const newNodes: ModelNode[] = keptOldIndices.map(oldIndex =>
    oldIndex === targetRef.node ? baseNode : renumber(doc.nodes[oldIndex], mapIndex));
  const remappedCanvases = remapDocCanvasPlaneRefs(doc, {
    beforeNodes: doc.nodes,
    afterNodes: newNodes,
    mapIndex: oldIndex => indexMap.get(oldIndex),
    removed: analysis.toRemove,
  });
  if ('error' in remappedCanvases) {
    throw refusal('REMOVE_HISTORY_DEPENDENCY', remappedCanvases.error);
  }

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

  const reqPlan = rebindRequirements(doc, {
    targetRef,
    oldBodyKey,
    oldLookKey,
    newBodyKey,
    frozenName,
    toRemove: analysis.toRemove,
    survivingBodyKeys,
    mapIndex,
  });
  if (!reqPlan.ok) throw refusal('REMOVE_HISTORY_DEPENDENCY', reqPlan.reason);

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
  if (reqPlan.requirements !== undefined) nextDoc.requirements = reqPlan.requirements;
  if (remappedCanvases.changed && remappedCanvases.canvases !== undefined) {
    nextDoc.canvases = remappedCanvases.canvases;
  }
  return nextDoc;
}

export const REMOVE_HISTORY_ID = 'remove-history' as const;
const REMOVE_HISTORY_NO_BODY = no('Select one body to remove its history.');

export const removeHistoryCommand: Command = {
  id: REMOVE_HISTORY_ID,
  label: 'Remove History',
  icon: 'cad-remove-history',
  hint: 'Freeze the selected body into a standalone base feature and collapse its upstream history in one undo step',
  group: 'modify',
  keywords: 'remove history freeze collapse flatten base feature brep direct edit',
  available: ctx => {
    const body = oneBody(ctx);
    if (!body) return REMOVE_HISTORY_NO_BODY;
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
