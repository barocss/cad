import {
  bodyNodeOf,
  emptyDoc,
  featureId,
  prefixDoc,
  type Axis,
  type BodyRef,
  type CurveBodyPatternAnchor,
  type CurveBodyPatternOrientation,
  type CurveBodyPatternPath,
  type CurveBodyPatternResultMode,
  type DocPlane,
  type ModelNode,
  type PlanarFaceOrPlaneSource,
  type PlaneAlongPathSource,
  type PlaneAxisSource,
  type StudioDoc,
} from '@barocss/cad-model/doc';
import { evaluateConstructionPlaneNode, partBreps } from '@barocss/cad-model/engine';
import { buildFaceSigMap, resolveAlias, resolveFaceNameOnBody, splitTargetAndAlias, unquote } from './directShapingBuilders.js';
import { resolveSingleSemanticEdgeOnBody, resolveSurfaceEmbossCurvedFaces } from './semanticRefHelpers.js';
import {
  assertAllowedKvKeys,
  cross3,
  evalAngleExpr,
  evalLengthExpr,
  evalScalarExpr,
  parseIdent,
  parseKvArgs,
  parseStrictBool,
  parseVec3,
  planeFor,
  splitTopLevelCommas,
} from './parseHelpers.js';
import { evaluateBarocadDocCached } from './sliceEvalCache.js';
import { composeConstructionSketchPlane } from './sketchBuilders.js';
import type { BodyRecord, PlaneRecord, SketchRecord, SliceBody, SliceEvaluatorContext } from './types.js';

const VALID_LIN_FP_KEYS = new Set(['axis', 'spacing', 'count', 'source', 'as']);
const VALID_CIRC_FP_KEYS = new Set(['axis', 'axis_vec', 'pivot', 'count', 'span', 'full', 'source', 'as']);
const VALID_FILL_FP_KEYS = new Set(['region', 'holes', 'anchor', 'spacing', 'count', 'spacing2', 'count2', 'margin', 'source', 'as']);
const VALID_CURVE_FP_KEYS = new Set(['path', 'spacing', 'count', 'source', 'as']);
const VALID_CURVE_BP_KEYS = new Set([
  'path', 'target', 'edge', 'face', 'count', 'spacing', 'ratios',
  'start_offset', 'end_offset', 'orientation', 'bank', 'anchor', 'result', 'as',
]);
const VALID_OFFSET_PLANE_KEYS = new Set(['from', 'face', 'offset', 'flip']);
const VALID_PLANE_ALONG_PATH_KEYS = new Set(['path', 'target', 'edge', 't', 'distance', 'from_end', 'flip']);
const VALID_PLANE_AT_ANGLE_KEYS = new Set(['axis', 'target', 'edge', 'origin', 'dir', 'path', 'seg', 'angle', 'ref', 'ref_body', 'ref_face', 'flip']);
const VALID_THREE_PT_PLANE_KEYS = new Set(['p1', 'p2', 'p3', 'flip']);
const VALID_TANGENT_PLANE_KEYS = new Set(['on', 'face', 'angle', 'elevation', 'parallel', 'flip']);
const VALID_FACE_KNURL_KEYS = new Set(['face', 'pattern', 'mode', 'count', 'depth', 'helix_angle', 'len', 'start_offset', 'end', 'as']);
const VALID_FACE_THREAD_KEYS = new Set([
  'face', 'mode', 'designation', 'pitch', 'd', 'len', 'end', 'relief',
  'clearance', 'hand', 'flank_angle', 'tolerance_class', 'start_offset', 'as',
]);
const VALID_SURFACE_EMBOSS_KEYS = new Set([
  'face', 'faces', 'sketch', 'sketches', 'mode', 'depth', 'projection',
  'dir', 'tolerance', 'tangent_chain', 'offset_x', 'offset_y', 'rot', 'name', 'as',
]);

const VALID_AXES = new Set<Axis>(['x', 'y', 'z']);
const VALID_KNURL_PATTERNS = new Set(['diamond', 'straight', 'diagonal-right', 'diagonal-left']);
const VALID_KNURL_MODES = new Set(['raised', 'cut']);
const VALID_THREAD_MODES = new Set(['cosmetic', 'modeled']);
const VALID_EMBOSS_MODES = new Set(['emboss', 'deboss', 'split-face']);
const VALID_EMBOSS_PROJ = new Set(['along-direction', 'closest-point', 'wrap']);
const VALID_CBP_ORIENT = new Set<CurveBodyPatternOrientation>(['follow-tangent', 'keep-orientation', 'surface-normal']);
const VALID_CBP_ANCHOR = new Set<CurveBodyPatternAnchor>(['center', 'origin', 'relative']);
const VALID_CBP_RESULT = new Set<CurveBodyPatternResultMode>(['one', 'separate']);

const DATUM_PLANES = new Set(['xy', 'xz', 'yz']);

export function pushSketchNodeForRef(
  ctx: SliceEvaluatorContext,
  sk: SketchRecord,
  overridePlane?: DocPlane,
): number {
  if (sk.planeRef !== undefined && !overridePlane) {
    const clean = { ...sk.profileNode, planeRef: sk.planeRef } as Record<string, unknown>;
    delete clean.plane;
    return ctx.pushNode(clean as unknown as ModelNode);
  }
  const clean = { ...sk.profileNode, ...(overridePlane ? { plane: overridePlane } : {}) } as Record<string, unknown>;
  delete clean.planeRef;
  return ctx.pushNode(clean as unknown as ModelNode);
}

export function resolveSketchPlaneTarget(
  targetRaw: string,
  planes: ReadonlyMap<string, PlaneRecord>,
  kv: Readonly<Record<string, string>>,
  env: Readonly<Record<string, number>> = {},
): { planeName: 'xy' | 'xz' | 'yz'; plane: DocPlane; planeRef?: number } | null {
  const lower = targetRaw.toLowerCase();
  if (DATUM_PLANES.has(lower)) return null;
  const rec = planes.get(targetRaw);
  if (!rec) {
    throw new Error(`Unknown sketch plane "${targetRaw}" (expected xy | xz | yz or a defined construction plane)`);
  }
  const hasOffsetOrRot = kv.at !== undefined || kv.rot !== undefined || kv.tilt !== undefined;
  const plane = hasOffsetOrRot ? composeConstructionSketchPlane(rec.plane, kv, env) : rec.plane;
  const n = plane.normal;
  const planeName: 'xy' | 'xz' | 'yz' =
    Math.abs(n[0]) >= Math.abs(n[1]) && Math.abs(n[0]) >= Math.abs(n[2])
      ? 'yz'
      : Math.abs(n[1]) >= Math.abs(n[2])
        ? 'xz'
        : 'xy';
  return { planeName, plane, ...(hasOffsetOrRot ? {} : { planeRef: rec.nodeIdx }) };
}

function parseIntInRange(raw: string | undefined, env: Readonly<Record<string, number>>, label: string, min: number, max: number): number {
  if (raw === undefined) throw new Error(`${label} is required`);
  const val = evalScalarExpr(raw, env, label);
  const rounded = Math.round(val);
  if (!Number.isFinite(val) || Math.abs(val - rounded) > 1e-6 || rounded < min || rounded > max) {
    throw new Error(`Invalid ${label} "${raw}" (expected integer in ${min}..${max})`);
  }
  return rounded;
}

function parsePosLen(raw: string | undefined, env: Readonly<Record<string, number>>, label: string): number {
  if (raw === undefined) throw new Error(`${label} is required`);
  const val = evalLengthExpr(raw, env, label);
  if (!Number.isFinite(val) || val <= 0) throw new Error(`Invalid ${label} "${raw}" (expected finite > 0)`);
  return val;
}

function parseOptPosLen(raw: string | undefined, env: Readonly<Record<string, number>>, label: string): number | undefined {
  return raw === undefined ? undefined : parsePosLen(raw, env, label);
}

function parseOptNonNegLen(raw: string | undefined, env: Readonly<Record<string, number>>, label: string): number | undefined {
  if (raw === undefined) return undefined;
  const val = evalLengthExpr(raw, env, label);
  if (!Number.isFinite(val) || val < 0) throw new Error(`Invalid ${label} "${raw}" (expected finite >= 0)`);
  return val;
}

function parseFiniteVec3(raw: string, env: Readonly<Record<string, number>>, kind: 'length' | 'scalar', label: string): [number, number, number] {
  const vec = parseVec3(raw, env, [0, 0, 0], kind, label);
  if (!vec.every((v) => Number.isFinite(v))) throw new Error(`Invalid ${label} "${raw}" (expected finite [x,y,z])`);
  return vec;
}

function parseNonZeroVec3(raw: string, env: Readonly<Record<string, number>>, label: string): [number, number, number] {
  const v = parseFiniteVec3(raw, env, 'scalar', label);
  if (Math.hypot(v[0], v[1], v[2]) <= 1e-9) throw new Error(`${label} must be a non-zero vector`);
  return v;
}

function parsePoint2Array(raw: string, env: Readonly<Record<string, number>>, label: string): [number, number][] {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) throw new Error(`Invalid ${label} "${raw}" (expected [[x,y], ...])`);
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) throw new Error(`${label} must contain 3 to 16 points`);
  const items = splitTopLevelCommas(inner);
  if (items.length < 3 || items.length > 16) throw new Error(`${label} must contain 3 to 16 points`);
  return items.map((item) => {
    const t = item.trim();
    if (!t.startsWith('[') || !t.endsWith(']')) throw new Error(`Invalid ${label} point "${item}" (expected [x,y])`);
    const coords = splitTopLevelCommas(t.slice(1, -1));
    if (coords.length !== 2) throw new Error(`Invalid ${label} point "${item}" (expected [x,y])`);
    const x = evalLengthExpr(coords[0], env, label);
    const y = evalLengthExpr(coords[1], env, label);
    if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 10000 || Math.abs(y) > 10000) {
      throw new Error(`Invalid ${label} point "${item}" (expected finite within ±10000 mm)`);
    }
    return [x, y];
  });
}

function parsePoint2(raw: string, env: Readonly<Record<string, number>>, label: string): [number, number] {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) throw new Error(`Invalid ${label} "${raw}" (expected [x,y])`);
  const coords = splitTopLevelCommas(trimmed.slice(1, -1));
  if (coords.length !== 2) throw new Error(`Invalid ${label} "${raw}" (expected [x,y])`);
  const x = evalLengthExpr(coords[0], env, label);
  const y = evalLengthExpr(coords[1], env, label);
  if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 10000 || Math.abs(y) > 10000) {
    throw new Error(`Invalid ${label} "${raw}" (expected finite within ±10000 mm)`);
  }
  return [x, y];
}

function parseStringOrIdentList(raw: string, label: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) throw new Error(`Invalid ${label} "${raw}" (expected [...])`);
  const items = splitTopLevelCommas(trimmed.slice(1, -1)).map((s) => s.trim()).filter(Boolean);
  if (items.length === 0) throw new Error(`${label} must contain at least one entry`);
  return items;
}

function parseAxis(raw: string | undefined, label: string): Axis {
  const a = (raw ? unquote(raw) : '').toLowerCase();
  if (!VALID_AXES.has(a as Axis)) throw new Error(`Invalid ${label} "${raw ?? ''}" (expected x | y | z)`);
  return a as Axis;
}

function bodyRefOf(rec: BodyRecord): BodyRef {
  return { node: rec.nodeIdx, side: rec.side ?? 'solid' };
}

function requireBody(localBodies: ReadonlyMap<string, BodyRecord>, id: string, construct: string, allowConsumed = false): BodyRecord {
  const rec = localBodies.get(id);
  if (!rec || (!allowConsumed && rec.consumed)) throw new Error(`Unknown body "${id}" in ${construct}`);
  return rec;
}

function resolveOptionalSource(
  kv: Readonly<Record<string, string>>,
  localBodies: ReadonlyMap<string, BodyRecord>,
  construct: string,
): BodyRef | undefined {
  if (kv.source === undefined) return undefined;
  const srcId = parseIdent(kv.source);
  if (!srcId) throw new Error(`Invalid ${construct} source identifier "${kv.source}"`);
  return bodyRefOf(requireBody(localBodies, srcId, construct, true));
}

function resolveEdgeNameOnBody(body: SliceBody, rawToken: string, targetId: string, construct: string): string {
  return resolveSingleSemanticEdgeOnBody(body, rawToken, targetId, construct);
}

function resolveCurvedFaceOnBody(body: SliceBody, rawToken: string, targetId: string, construct: string, requireCurved = true): string {
  const cleaned = unquote(rawToken);
  if (cleaned.toLowerCase() === 'curved') {
    const curved = body.mesh.faces.filter((f) => f.kind === 'curved' && Boolean(f.name));
    if (curved.length === 1) return curved[0].name!;
    if (curved.length === 0) throw new Error(`${construct} could not find a curved face on "${targetId}"`);
    const byArea = curved.map((f) => ({ name: f.name!, area: f.area ?? 0 })).sort((a, b) => b.area - a.area);
    const nonBevel = byArea.filter((f) => !/(?:^|\.)(?:chamfer|bevel|fillet)\b/i.test(f.name));
    if (nonBevel.length === 1) return nonBevel[0].name;
    if (byArea[0].area > 0 && byArea[0].area > (byArea[1]?.area ?? 0) * 1.5) return byArea[0].name;
    throw new Error(`${construct} found ${curved.length} curved faces on "${targetId}"; specify an explicit face name`);
  }
  if (!requireCurved) return resolveFaceNameOnBody(body, rawToken, targetId, construct);
  const curvedFaces = body.mesh.faces.filter((f) => f.kind === 'curved' && Boolean(f.name));
  const exact = curvedFaces.find((f) => f.name === cleaned) ?? curvedFaces.find((f) => f.name?.replace(/#\d+$/, '') === cleaned);
  if (exact?.name) return exact.name;
  const reqSuffix = cleaned.replace(/\bn\d+\./g, '');
  const reqBase = reqSuffix.replace(/#\d+$/, '');
  const matches = curvedFaces.filter((f) => {
    const s = f.name!.replace(/\bn\d+\./g, '');
    return s === reqSuffix || s.replace(/#\d+$/, '') === reqBase;
  });
  const uniqueBases = new Set(matches.map((f) => f.name!.replace(/#\d+$/, '')));
  if (uniqueBases.size === 1) return matches[0].name!;
  throw new Error(`${construct} could not find curved face "${cleaned}" on "${targetId}"`);
}

function resolvePlanarSource(
  rawFrom: string,
  faceRaw: string | undefined,
  planes: ReadonlyMap<string, PlaneRecord>,
  localBodies: ReadonlyMap<string, BodyRecord>,
  ctx: SliceEvaluatorContext,
  construct: string,
): PlanarFaceOrPlaneSource {
  const cleaned = unquote(rawFrom);
  const lower = cleaned.toLowerCase();
  if (DATUM_PLANES.has(lower)) {
    if (faceRaw !== undefined) throw new Error(`${construct} cannot combine datum plane "${lower}" with face=`);
    return { kind: 'plane', plane: planeFor(lower as 'xy' | 'xz' | 'yz') };
  }
  const pRec = planes.get(cleaned);
  if (pRec) {
    if (faceRaw !== undefined) throw new Error(`${construct} cannot combine construction plane "${cleaned}" with face=`);
    return { kind: 'plane-ref', planeRef: pRec.nodeIdx };
  }
  const bRec = localBodies.get(cleaned);
  if (bRec && !bRec.consumed) {
    if (faceRaw === undefined) throw new Error(`${construct} from body "${cleaned}" requires face=<name|dir>`);
    const slice = ctx.evaluateTargetSlice(bRec.nodeIdx);
    if (!slice.ok) throw new Error(`${construct} cannot inspect "${cleaned}": ${slice.errorMessage}`);
    return { kind: 'face', parent: bodyRefOf(bRec), faces: [resolveFaceNameOnBody(slice.body, faceRaw, cleaned, construct)] };
  }
  throw new Error(`Unknown plane or body "${cleaned}" in ${construct}`);
}

function commitBodyNode(
  node: ModelNode,
  targetId: string,
  outId: string,
  targetRec: BodyRecord,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  construct: string,
  partCount?: number,
): void {
  const probe = ctx.tryExtraNodeSlice(node);
  if (!probe.ok) {
    const cleanErr = construct === 'face_knurl'
      ? probe.errorMessage.replace(/^(?:\[n\d+\]\s*|n\d+:\s*)/, '')
      : probe.errorMessage;
    throw new Error(`${construct} failed on "${targetId}": ${cleanErr}`);
  }
  const nodeIdx = ctx.pushNode(node);
  if (outId === targetId) {
    targetRec.nodeIdx = nodeIdx;
    targetRec.side = 'solid';
    targetRec.loftMeta = undefined;
    if (partCount !== undefined) targetRec.partCount = partCount;
  } else {
    targetRec.consumed = true;
    localBodies.set(outId, {
      nodeIdx,
      rootIdx: nodeIdx,
      consumed: false,
      color: targetRec.color,
      material: targetRec.material,
      ...(partCount !== undefined ? { partCount } : {}),
    });
  }
}

function planeNeedsBreps(node: ModelNode): boolean {
  const rec = node as Record<string, unknown>;
  for (const k of ['source', 'axis', 'referencePlane', 'parallelPlane'] as const) {
    const sub = rec[k];
    if (sub && typeof sub === 'object' && 'parent' in sub) return true;
  }
  return false;
}

function evaluateAndCommitPlane(
  id: string,
  node: ModelNode,
  ctx: SliceEvaluatorContext,
  planes: Map<string, PlaneRecord>,
  construct: string,
): void {
  const base = emptyDoc();
  const tempDoc: StudioDoc = {
    ...base,
    parameters: { ...ctx.paramEnv },
    nodes: [...ctx.nodes, node],
  };
  let evaluated;
  try {
    let brepsByFeatureId: Map<string, ReturnType<typeof partBreps>[number]['brep']> | undefined;
    if (planeNeedsBreps(node) && ctx.nodes.length > 0) {
      const pDoc = prefixDoc({ ...base, parameters: { ...ctx.paramEnv }, nodes: [...ctx.nodes] }, ctx.nodes.length);
      brepsByFeatureId = new Map();
      for (const b of partBreps(pDoc)) {
        const ref = bodyNodeOf(pDoc.nodes, b.key);
        brepsByFeatureId.set(ref ? featureId(pDoc.nodes, ref.node) : b.key, b.brep);
      }
    }
    evaluated = evaluateConstructionPlaneNode(tempDoc, ctx.nodes.length, undefined, brepsByFeatureId);
  } catch (err) {
    throw new Error(`${construct} "${id}" failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  const nodeIdx = ctx.pushNode(node);
  planes.set(id, { nodeIdx, plane: evaluated.plane });
}

function splitPlaneHeader(rawHeader: string, construct: string, planes: ReadonlyMap<string, PlaneRecord>): { id: string; rest: string } {
  const m = rawHeader.match(/^([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/);
  if (!m) throw new Error(`${construct} requires a plane identifier`);
  const id = m[1];
  if (DATUM_PLANES.has(id.toLowerCase())) throw new Error(`${construct} name "${id}" conflicts with built-in datum plane`);
  if (planes.has(id)) throw new Error(`Duplicate construction plane "${id}"`);
  return { id, rest: m[2].trim() };
}

function emitLinearFeaturePattern(raw: string, env: Readonly<Record<string, number>>, ctx: SliceEvaluatorContext, localBodies: Map<string, BodyRecord>): void {
  const { targetId, trailingAlias, rest } = splitTargetAndAlias(raw, 'linear_feature_pattern');
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_LIN_FP_KEYS, 'linear_feature_pattern');
  const targetRec = requireBody(localBodies, targetId, 'linear_feature_pattern');
  const outId = resolveAlias(kv, trailingAlias, targetId, 'linear_feature_pattern', localBodies);
  const axis = parseAxis(kv.axis, 'linear_feature_pattern axis');
  const spacing = parsePosLen(kv.spacing, env, 'linear_feature_pattern spacing');
  const count = parseIntInRange(kv.count, env, 'linear_feature_pattern count', 1, 64);
  const source = resolveOptionalSource(kv, localBodies, 'linear_feature_pattern');
  const node: ModelNode = { kind: 'linear-feature-pattern', parent: bodyRefOf(targetRec), ...(source ? { source } : {}), axis, spacing, count };
  commitBodyNode(node, targetId, outId, targetRec, ctx, localBodies, 'linear_feature_pattern');
}

function emitCircularFeaturePattern(raw: string, env: Readonly<Record<string, number>>, ctx: SliceEvaluatorContext, localBodies: Map<string, BodyRecord>): void {
  const { targetId, trailingAlias, rest } = splitTargetAndAlias(raw, 'circular_feature_pattern');
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_CIRC_FP_KEYS, 'circular_feature_pattern');
  const targetRec = requireBody(localBodies, targetId, 'circular_feature_pattern');
  const outId = resolveAlias(kv, trailingAlias, targetId, 'circular_feature_pattern', localBodies);
  const count = parseIntInRange(kv.count, env, 'circular_feature_pattern count', 1, 64);
  const axisVector = kv.axis_vec !== undefined ? parseNonZeroVec3(kv.axis_vec, env, 'circular_feature_pattern axis_vec') : undefined;
  const axis: Axis = kv.axis !== undefined ? parseAxis(kv.axis, 'circular_feature_pattern axis') : 'z';
  const pivot = kv.pivot !== undefined ? parseFiniteVec3(kv.pivot, env, 'length', 'circular_feature_pattern pivot') : undefined;
  const fullExplicit = kv.full !== undefined ? parseStrictBool(kv.full, 'full', false) : undefined;
  const span = kv.span !== undefined ? evalAngleExpr(kv.span, env, 'circular_feature_pattern span') : undefined;
  if (fullExplicit === true && span !== undefined) throw new Error('circular_feature_pattern cannot specify both full=true and span=');
  if (fullExplicit === false && span === undefined) throw new Error('circular_feature_pattern full=false requires span=<deg>');
  if (span !== undefined && (!Number.isFinite(span) || span <= 0 || span > 360)) {
    throw new Error(`Invalid circular_feature_pattern span "${kv.span}" (expected 0 < span <= 360)`);
  }
  const full = span !== undefined ? undefined : (fullExplicit ?? true);
  const source = resolveOptionalSource(kv, localBodies, 'circular_feature_pattern');
  const node: ModelNode = {
    kind: 'circular-feature-pattern',
    parent: bodyRefOf(targetRec),
    ...(source ? { source } : {}),
    axis,
    ...(axisVector ? { axisVector } : {}),
    ...(pivot ? { pivot } : {}),
    count,
    ...(span !== undefined ? { span } : {}),
    ...(full !== undefined ? { full } : {}),
  };
  commitBodyNode(node, targetId, outId, targetRec, ctx, localBodies, 'circular_feature_pattern');
}

function emitFillFeaturePattern(raw: string, env: Readonly<Record<string, number>>, ctx: SliceEvaluatorContext, localBodies: Map<string, BodyRecord>): void {
  const { targetId, trailingAlias, rest } = splitTargetAndAlias(raw, 'fill_feature_pattern');
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_FILL_FP_KEYS, 'fill_feature_pattern');
  const targetRec = requireBody(localBodies, targetId, 'fill_feature_pattern');
  const outId = resolveAlias(kv, trailingAlias, targetId, 'fill_feature_pattern', localBodies);
  if (!kv.region) throw new Error('fill_feature_pattern requires region=[[x,y], ...]');
  if (!kv.anchor) throw new Error('fill_feature_pattern requires anchor=[ax,ay]');
  const points = parsePoint2Array(kv.region, env, 'fill_feature_pattern region');
  let holes: [number, number][][] | undefined;
  if (kv.holes !== undefined) {
    const trimmed = kv.holes.trim();
    if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) throw new Error('Invalid fill_feature_pattern holes (expected [[[x,y],...],...])');
    holes = splitTopLevelCommas(trimmed.slice(1, -1)).map((h) => parsePoint2Array(h, env, 'fill_feature_pattern hole'));
    if (holes.length === 0) throw new Error('fill_feature_pattern holes must be non-empty');
  }
  const anchor = parsePoint2(kv.anchor, env, 'fill_feature_pattern anchor');
  const spacing = parsePosLen(kv.spacing, env, 'fill_feature_pattern spacing');
  const spacing2 = kv.spacing2 !== undefined ? parsePosLen(kv.spacing2, env, 'fill_feature_pattern spacing2') : spacing;
  const margin = parseOptNonNegLen(kv.margin, env, 'fill_feature_pattern margin');
  const m = margin ?? 0;
  const maxX = Math.max(...points.map((p) => p[0])), maxY = Math.max(...points.map((p) => p[1]));
  let count = kv.count !== undefined ? parseIntInRange(kv.count, env, 'fill_feature_pattern count', 1, 64) : Math.max(1, Math.min(64, Math.floor(Math.max(0, maxX - anchor[0] - m) / spacing) + 1));
  let count2 = kv.count2 !== undefined ? parseIntInRange(kv.count2, env, 'fill_feature_pattern count2', 1, 64) : Math.max(1, Math.min(64, Math.floor(Math.max(0, maxY - anchor[1] - m) / spacing2) + 1));
  if (count * count2 > 64 && (kv.count === undefined || kv.count2 === undefined)) {
    if (kv.count !== undefined) count2 = Math.max(1, Math.floor(64 / count));
    else if (kv.count2 !== undefined) count = Math.max(1, Math.floor(64 / count2));
    else { count = Math.max(1, Math.min(64, Math.floor(count * Math.sqrt(64 / (count * count2))))); count2 = Math.max(1, Math.min(64, Math.floor(64 / count))); }
  }
  const source = resolveOptionalSource(kv, localBodies, 'fill_feature_pattern');
  const node: ModelNode = {
    kind: 'fill-feature-pattern',
    parent: bodyRefOf(targetRec),
    ...(source ? { source } : {}),
    region: { points, ...(holes ? { holes } : {}) },
    anchor,
    spacing,
    count,
    spacing2,
    count2,
    ...(margin !== undefined ? { margin } : {}),
  };
  commitBodyNode(node, targetId, outId, targetRec, ctx, localBodies, 'fill_feature_pattern');
}

function emitCurveFeaturePattern(
  raw: string,
  env: Readonly<Record<string, number>>,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  sketches: ReadonlyMap<string, SketchRecord>,
): void {
  const { targetId, trailingAlias, rest } = splitTargetAndAlias(raw, 'curve_feature_pattern');
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_CURVE_FP_KEYS, 'curve_feature_pattern');
  const targetRec = requireBody(localBodies, targetId, 'curve_feature_pattern');
  const outId = resolveAlias(kv, trailingAlias, targetId, 'curve_feature_pattern', localBodies);
  const pathId = parseIdent(kv.path);
  if (!pathId) throw new Error('curve_feature_pattern requires path=<openSketchId>');
  const sk = sketches.get(pathId);
  if (!sk) throw new Error(`Unknown path sketch "${pathId}" in curve_feature_pattern`);
  if (!sk.isPath) throw new Error(`curve_feature_pattern path "${pathId}" must be an open path sketch`);
  const spacing = parsePosLen(kv.spacing, env, 'curve_feature_pattern spacing');
  const count = parseIntInRange(kv.count, env, 'curve_feature_pattern count', 1, 64);
  const source = resolveOptionalSource(kv, localBodies, 'curve_feature_pattern');
  const skIdx = pushSketchNodeForRef(ctx, sk);
  const node: ModelNode = {
    kind: 'curve-feature-pattern',
    parent: bodyRefOf(targetRec),
    ...(source ? { source } : {}),
    path: { sketch: skIdx },
    spacing,
    count,
  };
  commitBodyNode(node, targetId, outId, targetRec, ctx, localBodies, 'curve_feature_pattern');
}

function emitCurveBodyPattern(
  raw: string,
  env: Readonly<Record<string, number>>,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  sketches: ReadonlyMap<string, SketchRecord>,
): void {
  const { targetId, trailingAlias, rest } = splitTargetAndAlias(raw, 'curve_body_pattern');
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_CURVE_BP_KEYS, 'curve_body_pattern');
  const targetRec = requireBody(localBodies, targetId, 'curve_body_pattern');
  const outId = resolveAlias(kv, trailingAlias, targetId, 'curve_body_pattern', localBodies);
  const hasSketchPath = kv.path !== undefined;
  const hasEdgePath = kv.target !== undefined || kv.edge !== undefined;
  if (hasSketchPath === hasEdgePath) {
    throw new Error('curve_body_pattern requires either path=<sketchId> or target=<bodyId> edge=<name>');
  }
  const modeCount = Number(kv.count !== undefined) + Number(kv.spacing !== undefined) + Number(kv.ratios !== undefined);
  if (modeCount !== 1) throw new Error('curve_body_pattern requires exactly one of count=, spacing=, or ratios=[...]');
  let path: CurveBodyPatternPath;
  if (hasSketchPath) {
    if (kv.face !== undefined) throw new Error('curve_body_pattern face= is only valid with target=/edge=');
    const pathId = parseIdent(kv.path);
    if (!pathId) throw new Error('curve_body_pattern path= requires a sketch identifier');
    const sk = sketches.get(pathId);
    if (!sk) throw new Error(`Unknown path sketch "${pathId}" in curve_body_pattern`);
    path = { sketch: pushSketchNodeForRef(ctx, sk) };
  } else {
    const guideId = parseIdent(kv.target);
    if (!guideId || !kv.edge) throw new Error('curve_body_pattern edge guide requires both target=<bodyId> and edge=<name>');
    const guideRec = requireBody(localBodies, guideId, 'curve_body_pattern', true);
    const slice = ctx.evaluateTargetSlice(guideRec.nodeIdx);
    if (!slice.ok) throw new Error(`curve_body_pattern cannot inspect guide "${guideId}": ${slice.errorMessage}`);
    const edgeName = resolveEdgeNameOnBody(slice.body, kv.edge, guideId, 'curve_body_pattern');
    const faceName = kv.face !== undefined ? resolveFaceNameOnBody(slice.body, kv.face, guideId, 'curve_body_pattern') : undefined;
    path = { body: bodyRefOf(guideRec), edges: [edgeName], ...(faceName ? { face: faceName } : {}) };
  }
  const spacingMode = kv.count !== undefined ? 'count' : kv.spacing !== undefined ? 'spacing' : 'ratios';
  const count = kv.count !== undefined ? parseIntInRange(kv.count, env, 'curve_body_pattern count', 1, 64) : undefined;
  const spacing = kv.spacing !== undefined ? parsePosLen(kv.spacing, env, 'curve_body_pattern spacing') : undefined;
  let ratios: number[] | undefined;
  if (kv.ratios !== undefined) {
    const items = parseStringOrIdentList(kv.ratios, 'curve_body_pattern ratios');
    ratios = items.map((s) => {
      const v = evalScalarExpr(s, env, 'curve_body_pattern ratios');
      if (!Number.isFinite(v) || v < 0 || v > 1) throw new Error(`Invalid curve_body_pattern ratio "${s}" (expected 0..1)`);
      return v;
    });
  }
  const startOffset = parseOptNonNegLen(kv.start_offset, env, 'curve_body_pattern start_offset');
  const endOffset = parseOptNonNegLen(kv.end_offset, env, 'curve_body_pattern end_offset');
  const orientation = (kv.orientation !== undefined ? unquote(kv.orientation).toLowerCase() : 'follow-tangent') as CurveBodyPatternOrientation;
  if (!VALID_CBP_ORIENT.has(orientation)) throw new Error(`Invalid curve_body_pattern orientation "${kv.orientation}"`);
  const bankDeg = kv.bank !== undefined ? evalAngleExpr(kv.bank, env, 'curve_body_pattern bank') : undefined;
  if (bankDeg !== undefined && !Number.isFinite(bankDeg)) throw new Error(`Invalid curve_body_pattern bank "${kv.bank}"`);
  const anchor = kv.anchor !== undefined ? unquote(kv.anchor).toLowerCase() as CurveBodyPatternAnchor : undefined;
  if (anchor !== undefined && !VALID_CBP_ANCHOR.has(anchor)) throw new Error(`Invalid curve_body_pattern anchor "${kv.anchor}"`);
  const result = (kv.result !== undefined ? unquote(kv.result).toLowerCase() : 'one') as CurveBodyPatternResultMode;
  if (!VALID_CBP_RESULT.has(result)) throw new Error(`Invalid curve_body_pattern result "${kv.result}"`);
  const node: ModelNode = {
    kind: 'curve-body-pattern',
    parent: bodyRefOf(targetRec),
    path,
    spacingMode,
    ...(count !== undefined ? { count } : {}),
    ...(spacing !== undefined ? { spacing } : {}),
    ...(ratios !== undefined ? { ratios } : {}),
    ...(startOffset !== undefined ? { startOffset } : {}),
    ...(endOffset !== undefined ? { endOffset } : {}),
    orientation,
    ...(bankDeg !== undefined ? { bankDeg } : {}),
    ...(anchor !== undefined ? { anchor } : {}),
    ...(result !== 'one' ? { result } : {}),
  };
  let partCount: number | undefined;
  if (result === 'separate') {
    const { subDoc } = ctx.buildNodeSliceDoc([], node);
    const ev = evaluateBarocadDocCached(subDoc);
    if (!ev.ok) throw new Error(`curve_body_pattern failed on "${targetId}": ${ev.error.detail}`);
    partCount = ev.bodies.length;
  }
  commitBodyNode(node, targetId, outId, targetRec, ctx, localBodies, 'curve_body_pattern', partCount);
}

function emitOffsetPlane(
  raw: string,
  env: Readonly<Record<string, number>>,
  ctx: SliceEvaluatorContext,
  localBodies: ReadonlyMap<string, BodyRecord>,
  planes: Map<string, PlaneRecord>,
): void {
  const { id, rest } = splitPlaneHeader(raw, 'offset_plane', planes);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_OFFSET_PLANE_KEYS, 'offset_plane');
  if (!kv.from) throw new Error('offset_plane requires from=<xy|xz|yz|planeId|bodyId>');
  if (kv.offset === undefined) throw new Error('offset_plane requires offset=<mm>');
  const offset = evalLengthExpr(kv.offset, env, 'offset_plane offset');
  if (!Number.isFinite(offset)) throw new Error(`Invalid offset_plane offset "${kv.offset}"`);
  const flip = parseStrictBool(kv.flip, 'flip', false);
  const source = resolvePlanarSource(kv.from, kv.face, planes, localBodies, ctx, 'offset_plane');
  evaluateAndCommitPlane(id, { kind: 'offset-plane', name: id, source, offset, ...(flip ? { flip: true } : {}) }, ctx, planes, 'offset_plane');
}

function emitPlaneAlongPath(
  raw: string,
  env: Readonly<Record<string, number>>,
  ctx: SliceEvaluatorContext,
  localBodies: ReadonlyMap<string, BodyRecord>,
  sketches: ReadonlyMap<string, SketchRecord>,
  planes: Map<string, PlaneRecord>,
): void {
  const { id, rest } = splitPlaneHeader(raw, 'plane_along_path', planes);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_PLANE_ALONG_PATH_KEYS, 'plane_along_path');
  const hasSketch = kv.path !== undefined;
  const hasEdge = kv.target !== undefined || kv.edge !== undefined;
  if (hasSketch === hasEdge) throw new Error('plane_along_path requires either path=<sketchId> or target=<bodyId> edge=<name>');
  if (kv.t !== undefined && kv.distance !== undefined) throw new Error('plane_along_path cannot specify both t= and distance=');
  let source: PlaneAlongPathSource;
  if (hasSketch) {
    const pathId = parseIdent(kv.path);
    if (!pathId) throw new Error('plane_along_path path= requires a sketch identifier');
    const sk = sketches.get(pathId);
    if (!sk) throw new Error(`Unknown path sketch "${pathId}" in plane_along_path`);
    source = { kind: 'sketch', sketch: pushSketchNodeForRef(ctx, sk) };
  } else {
    const bId = parseIdent(kv.target);
    if (!bId || !kv.edge) throw new Error('plane_along_path edge source requires both target=<bodyId> and edge=<name>');
    const bRec = requireBody(localBodies, bId, 'plane_along_path', true);
    const slice = ctx.evaluateTargetSlice(bRec.nodeIdx);
    if (!slice.ok) throw new Error(`plane_along_path cannot inspect "${bId}": ${slice.errorMessage}`);
    source = { kind: 'edge', parent: bodyRefOf(bRec), edge: resolveEdgeNameOnBody(slice.body, kv.edge, bId, 'plane_along_path') };
  }
  const t = kv.t !== undefined ? evalScalarExpr(kv.t, env, 'plane_along_path t') : (kv.distance === undefined ? 0.5 : undefined);
  if (t !== undefined && (!Number.isFinite(t) || t < 0 || t > 1)) throw new Error(`Invalid plane_along_path t "${kv.t}" (expected 0..1)`);
  const distanceMm = parseOptNonNegLen(kv.distance, env, 'plane_along_path distance');
  const fromEnd = parseStrictBool(kv.from_end, 'from_end', false);
  const flip = parseStrictBool(kv.flip, 'flip', false);
  evaluateAndCommitPlane(id, {
    kind: 'plane-along-path',
    name: id,
    source,
    ...(t !== undefined ? { t } : {}),
    ...(distanceMm !== undefined ? { distanceMm } : {}),
    ...(fromEnd ? { fromEnd: true } : {}),
    ...(flip ? { flip: true } : {}),
  }, ctx, planes, 'plane_along_path');
}

function emitPlaneAtAngle(
  raw: string,
  env: Readonly<Record<string, number>>,
  ctx: SliceEvaluatorContext,
  localBodies: ReadonlyMap<string, BodyRecord>,
  sketches: ReadonlyMap<string, SketchRecord>,
  planes: Map<string, PlaneRecord>,
): void {
  const { id, rest } = splitPlaneHeader(raw, 'plane_at_angle', planes);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_PLANE_AT_ANGLE_KEYS, 'plane_at_angle');
  if (kv.angle === undefined) throw new Error('plane_at_angle requires angle=<deg>');
  const angleDeg = evalAngleExpr(kv.angle, env, 'plane_at_angle angle');
  if (!Number.isFinite(angleDeg)) throw new Error(`Invalid plane_at_angle angle "${kv.angle}"`);
  const axisKinds = Number(kv.axis !== undefined) + Number(kv.target !== undefined || kv.edge !== undefined)
    + Number(kv.origin !== undefined || kv.dir !== undefined) + Number(kv.path !== undefined);
  if (axisKinds !== 1) throw new Error('plane_at_angle requires exactly one of axis=, target=/edge=, origin=/dir=, or path=');
  let axis: PlaneAxisSource;
  if (kv.axis !== undefined) {
    axis = { kind: 'datum', axis: parseAxis(kv.axis, 'plane_at_angle axis') };
  } else if (kv.target !== undefined || kv.edge !== undefined) {
    const bId = parseIdent(kv.target);
    if (!bId || !kv.edge) throw new Error('plane_at_angle edge axis requires both target=<bodyId> and edge=<name>');
    const bRec = requireBody(localBodies, bId, 'plane_at_angle', true);
    const slice = ctx.evaluateTargetSlice(bRec.nodeIdx);
    if (!slice.ok) throw new Error(`plane_at_angle cannot inspect "${bId}": ${slice.errorMessage}`);
    axis = { kind: 'edge', parent: bodyRefOf(bRec), edge: resolveEdgeNameOnBody(slice.body, kv.edge, bId, 'plane_at_angle') };
  } else if (kv.origin !== undefined || kv.dir !== undefined) {
    if (!kv.origin || !kv.dir) throw new Error('plane_at_angle line axis requires both origin=[x,y,z] and dir=[dx,dy,dz]');
    axis = {
      kind: 'line',
      origin: parseFiniteVec3(kv.origin, env, 'length', 'plane_at_angle origin'),
      direction: parseNonZeroVec3(kv.dir, env, 'plane_at_angle dir'),
    };
  } else {
    const pathId = parseIdent(kv.path);
    if (!pathId) throw new Error('plane_at_angle path= requires a sketch identifier');
    const sk = sketches.get(pathId);
    if (!sk) throw new Error(`Unknown sketch "${pathId}" in plane_at_angle`);
    const seg = kv.seg !== undefined ? parseIntInRange(kv.seg, env, 'plane_at_angle seg', 0, 1024) : 0;
    axis = { kind: 'sketch', sketch: pushSketchNodeForRef(ctx, sk), segment: seg };
  }
  if (kv.ref !== undefined && (kv.ref_body !== undefined || kv.ref_face !== undefined)) {
    throw new Error('plane_at_angle cannot specify both ref= and ref_body=/ref_face=');
  }
  const referencePlane = kv.ref !== undefined
    ? resolvePlanarSource(kv.ref, undefined, planes, localBodies, ctx, 'plane_at_angle')
    : kv.ref_body !== undefined
      ? resolvePlanarSource(kv.ref_body, kv.ref_face, planes, localBodies, ctx, 'plane_at_angle')
      : undefined;
  const flip = parseStrictBool(kv.flip, 'flip', false);
  evaluateAndCommitPlane(id, {
    kind: 'plane-at-angle',
    name: id,
    axis,
    angleDeg,
    ...(referencePlane ? { referencePlane } : {}),
    ...(flip ? { flip: true } : {}),
  }, ctx, planes, 'plane_at_angle');
}

function emitThreePointPlane(raw: string, env: Readonly<Record<string, number>>, ctx: SliceEvaluatorContext, planes: Map<string, PlaneRecord>): void {
  const { id, rest } = splitPlaneHeader(raw, 'three_point_plane', planes);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_THREE_PT_PLANE_KEYS, 'three_point_plane');
  if (!kv.p1 || !kv.p2 || !kv.p3) throw new Error('three_point_plane requires p1=[x,y,z], p2=[x,y,z], and p3=[x,y,z]');
  const p1 = parseFiniteVec3(kv.p1, env, 'length', 'three_point_plane p1');
  const p2 = parseFiniteVec3(kv.p2, env, 'length', 'three_point_plane p2');
  const p3 = parseFiniteVec3(kv.p3, env, 'length', 'three_point_plane p3');
  const v1: [number, number, number] = [p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]];
  const v2: [number, number, number] = [p3[0] - p1[0], p3[1] - p1[1], p3[2] - p1[2]];
  const n = cross3(v1, v2);
  if (Math.hypot(n[0], n[1], n[2]) <= 1e-9) throw new Error('three_point_plane points must not be collinear or coincident');
  const flip = parseStrictBool(kv.flip, 'flip', false);
  evaluateAndCommitPlane(id, {
    kind: 'three-point-plane',
    name: id,
    points: [{ kind: 'point', point: p1 }, { kind: 'point', point: p2 }, { kind: 'point', point: p3 }],
    ...(flip ? { flip: true } : {}),
  }, ctx, planes, 'three_point_plane');
}

function emitTangentPlane(
  raw: string,
  env: Readonly<Record<string, number>>,
  ctx: SliceEvaluatorContext,
  localBodies: ReadonlyMap<string, BodyRecord>,
  planes: Map<string, PlaneRecord>,
): void {
  const { id, rest } = splitPlaneHeader(raw, 'tangent_plane', planes);
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_TANGENT_PLANE_KEYS, 'tangent_plane');
  const onId = parseIdent(kv.on);
  if (!onId || !kv.face) throw new Error('tangent_plane requires on=<bodyId> and face=<name|curved>');
  const onRec = requireBody(localBodies, onId, 'tangent_plane', true);
  const slice = ctx.evaluateTargetSlice(onRec.nodeIdx);
  if (!slice.ok) throw new Error(`tangent_plane cannot inspect "${onId}": ${slice.errorMessage}`);
  const faceName = resolveCurvedFaceOnBody(slice.body, kv.face, onId, 'tangent_plane');
  const hasAng = kv.angle !== undefined || kv.elevation !== undefined;
  if (hasAng && kv.parallel !== undefined) throw new Error('tangent_plane cannot combine angle=/elevation= with parallel=');
  const angleDeg = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'tangent_plane angle') : undefined;
  const elevationDeg = kv.elevation !== undefined ? evalAngleExpr(kv.elevation, env, 'tangent_plane elevation') : undefined;
  if (angleDeg !== undefined && !Number.isFinite(angleDeg)) throw new Error(`Invalid tangent_plane angle "${kv.angle}"`);
  if (elevationDeg !== undefined && !Number.isFinite(elevationDeg)) throw new Error(`Invalid tangent_plane elevation "${kv.elevation}"`);
  const parallelPlane = kv.parallel !== undefined ? resolvePlanarSource(kv.parallel, undefined, planes, localBodies, ctx, 'tangent_plane') : undefined;
  const flip = parseStrictBool(kv.flip, 'flip', false);
  evaluateAndCommitPlane(id, {
    kind: 'tangent-plane',
    name: id,
    source: { parent: bodyRefOf(onRec), faces: [faceName] },
    ...(angleDeg !== undefined ? { angleDeg } : {}),
    ...(elevationDeg !== undefined ? { elevationDeg } : {}),
    ...(parallelPlane ? { parallelPlane } : {}),
    ...(flip ? { flip: true } : {}),
  }, ctx, planes, 'tangent_plane');
}

function emitFaceKnurl(raw: string, env: Readonly<Record<string, number>>, ctx: SliceEvaluatorContext, localBodies: Map<string, BodyRecord>): void {
  const { targetId, trailingAlias, rest } = splitTargetAndAlias(raw, 'face_knurl');
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_FACE_KNURL_KEYS, 'face_knurl');
  const targetRec = requireBody(localBodies, targetId, 'face_knurl');
  const outId = resolveAlias(kv, trailingAlias, targetId, 'face_knurl', localBodies);
  if (!kv.face) throw new Error('face_knurl requires face=<name|curved>');
  const slice = ctx.evaluateTargetSlice(targetRec.nodeIdx);
  if (!slice.ok) throw new Error(`face_knurl cannot inspect "${targetId}": ${slice.errorMessage}`);
  const face = resolveCurvedFaceOnBody(slice.body, kv.face, targetId, 'face_knurl');
  const pattern = kv.pattern !== undefined ? unquote(kv.pattern).toLowerCase() : undefined;
  if (pattern !== undefined && !VALID_KNURL_PATTERNS.has(pattern)) throw new Error(`Invalid face_knurl pattern "${kv.pattern}"`);
  const mode = kv.mode !== undefined ? unquote(kv.mode).toLowerCase() : undefined;
  if (mode !== undefined && !VALID_KNURL_MODES.has(mode)) throw new Error(`Invalid face_knurl mode "${kv.mode}"`);
  const count = kv.count !== undefined ? parseIntInRange(kv.count, env, 'face_knurl count', 1, 256) : undefined;
  const depth = parseOptPosLen(kv.depth, env, 'face_knurl depth');
  const helixAngle = kv.helix_angle !== undefined ? evalAngleExpr(kv.helix_angle, env, 'face_knurl helix_angle') : undefined;
  if (helixAngle !== undefined && (!Number.isFinite(helixAngle) || helixAngle <= 0 || helixAngle >= 85)) {
    throw new Error(`Invalid face_knurl helix_angle "${kv.helix_angle}" (expected 0 < angle < 85)`);
  }
  const length = parseOptPosLen(kv.len, env, 'face_knurl len');
  const startOffset = parseOptNonNegLen(kv.start_offset, env, 'face_knurl start_offset');
  const end = kv.end !== undefined ? unquote(kv.end) : undefined;
  if (end !== undefined && end !== '+' && end !== '-') throw new Error(`Invalid face_knurl end "${kv.end}" (expected + | -)`);
  const node: ModelNode = {
    kind: 'face-knurl',
    parent: bodyRefOf(targetRec),
    face,
    ...(pattern ? { pattern: pattern as 'diamond' | 'straight' | 'diagonal-right' | 'diagonal-left' } : {}),
    ...(mode ? { mode: mode as 'raised' | 'cut' } : {}),
    ...(count !== undefined ? { count } : {}),
    ...(depth !== undefined ? { depth } : {}),
    ...(helixAngle !== undefined ? { helixAngle } : {}),
    ...(length !== undefined ? { length } : {}),
    ...(startOffset !== undefined ? { startOffset } : {}),
    ...(end ? { end } : {}),
  };
  commitBodyNode(node, targetId, outId, targetRec, ctx, localBodies, 'face_knurl');
}

function emitFaceThread(raw: string, env: Readonly<Record<string, number>>, ctx: SliceEvaluatorContext, localBodies: Map<string, BodyRecord>): void {
  const { targetId, trailingAlias, rest } = splitTargetAndAlias(raw, 'face_thread');
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_FACE_THREAD_KEYS, 'face_thread');
  const targetRec = requireBody(localBodies, targetId, 'face_thread');
  const outId = resolveAlias(kv, trailingAlias, targetId, 'face_thread', localBodies);
  if (!kv.face) throw new Error('face_thread requires face=<name|curved>');
  const slice = ctx.evaluateTargetSlice(targetRec.nodeIdx);
  if (!slice.ok) throw new Error(`face_thread cannot inspect "${targetId}": ${slice.errorMessage}`);
  const face = resolveCurvedFaceOnBody(slice.body, kv.face, targetId, 'face_thread');
  const mode = kv.mode !== undefined ? unquote(kv.mode).toLowerCase() : undefined;
  if (mode !== undefined && !VALID_THREAD_MODES.has(mode)) throw new Error(`Invalid face_thread mode "${kv.mode}"`);
  const pitch = parseOptPosLen(kv.pitch, env, 'face_thread pitch');
  const diameter = parseOptPosLen(kv.d, env, 'face_thread d');
  const length = parseOptPosLen(kv.len, env, 'face_thread len');
  const relief = parseOptNonNegLen(kv.relief, env, 'face_thread relief');
  const startOffset = parseOptNonNegLen(kv.start_offset, env, 'face_thread start_offset');
  const clearance = kv.clearance !== undefined ? evalScalarExpr(kv.clearance, env, 'face_thread clearance') : undefined;
  if (clearance !== undefined && (!Number.isFinite(clearance) || clearance < 0)) {
    throw new Error(`Invalid face_thread clearance "${kv.clearance}" (expected finite >= 0)`);
  }
  const flankAngle = kv.flank_angle !== undefined ? evalAngleExpr(kv.flank_angle, env, 'face_thread flank_angle') : undefined;
  if (flankAngle !== undefined && (!Number.isFinite(flankAngle) || flankAngle <= 0 || flankAngle >= 180)) {
    throw new Error(`Invalid face_thread flank_angle "${kv.flank_angle}" (expected 0 < angle < 180)`);
  }
  const hand = kv.hand !== undefined ? unquote(kv.hand).toLowerCase() : undefined;
  if (hand !== undefined && hand !== 'left' && hand !== 'right') throw new Error(`Invalid face_thread hand "${kv.hand}" (expected left | right)`);
  const end = kv.end !== undefined ? unquote(kv.end) : undefined;
  if (end !== undefined && end !== '+' && end !== '-') throw new Error(`Invalid face_thread end "${kv.end}" (expected + | -)`);
  const designation = kv.designation !== undefined ? unquote(kv.designation) : undefined;
  const toleranceClass = kv.tolerance_class !== undefined ? unquote(kv.tolerance_class) : undefined;
  const node: ModelNode = {
    kind: 'face-thread',
    parent: bodyRefOf(targetRec),
    face,
    ...(mode ? { mode: mode as 'cosmetic' | 'modeled' } : {}),
    ...(designation ? { designation } : {}),
    ...(pitch !== undefined ? { pitch } : {}),
    ...(diameter !== undefined ? { diameter } : {}),
    ...(length !== undefined ? { length } : {}),
    ...(end ? { end } : {}),
    ...(relief !== undefined ? { relief } : {}),
    ...(clearance !== undefined ? { clearance } : {}),
    ...(hand ? { hand } : {}),
    ...(flankAngle !== undefined ? { flankAngle } : {}),
    ...(toleranceClass ? { toleranceClass } : {}),
    ...(startOffset !== undefined ? { startOffset } : {}),
  };
  commitBodyNode(node, targetId, outId, targetRec, ctx, localBodies, 'face_thread');
}

function emitSurfaceEmboss(
  raw: string,
  env: Readonly<Record<string, number>>,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  sketches: ReadonlyMap<string, SketchRecord>,
): void {
  const { targetId, trailingAlias, rest } = splitTargetAndAlias(raw, 'surface_emboss');
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_SURFACE_EMBOSS_KEYS, 'surface_emboss');
  const targetRec = requireBody(localBodies, targetId, 'surface_emboss');
  const outId = resolveAlias(kv, trailingAlias, targetId, 'surface_emboss', localBodies);
  if ((kv.face === undefined) === (kv.faces === undefined)) {
    throw new Error('surface_emboss requires exactly one of face=<name|dir|all> or faces=[...]');
  }
  if ((kv.sketch === undefined) === (kv.sketches === undefined)) {
    throw new Error('surface_emboss requires exactly one of sketch=<id> or sketches=[...]');
  }
  const mode = (kv.mode ? unquote(kv.mode) : '').toLowerCase();
  if (!VALID_EMBOSS_MODES.has(mode)) throw new Error(`Invalid surface_emboss mode "${kv.mode ?? ''}" (expected emboss | deboss | split-face)`);
  const depth = parseOptPosLen(kv.depth, env, 'surface_emboss depth');
  if (mode === 'split-face' && depth !== undefined) throw new Error('surface_emboss mode=split-face does not accept depth=');
  if (mode !== 'split-face' && depth === undefined) throw new Error(`surface_emboss mode=${mode} requires depth=<mm>`);
  const projection = kv.projection !== undefined ? unquote(kv.projection).toLowerCase() : undefined;
  if (projection !== undefined && !VALID_EMBOSS_PROJ.has(projection)) {
    throw new Error(`Invalid surface_emboss projection "${kv.projection}"`);
  }
  const direction = kv.dir !== undefined ? parseNonZeroVec3(kv.dir, env, 'surface_emboss dir') : undefined;
  const tolerance = kv.tolerance !== undefined ? evalScalarExpr(kv.tolerance, env, 'surface_emboss tolerance') : undefined;
  if (tolerance !== undefined && (!Number.isFinite(tolerance) || tolerance <= 0)) {
    throw new Error(`Invalid surface_emboss tolerance "${kv.tolerance}" (expected finite > 0)`);
  }
  const tangentChain = kv.tangent_chain !== undefined ? parseStrictBool(kv.tangent_chain, 'tangent_chain', false) : undefined;
  const offsetX = kv.offset_x !== undefined ? evalLengthExpr(kv.offset_x, env, 'surface_emboss offset_x') : undefined;
  const offsetY = kv.offset_y !== undefined ? evalLengthExpr(kv.offset_y, env, 'surface_emboss offset_y') : undefined;
  const rotationDeg = kv.rot !== undefined ? evalAngleExpr(kv.rot, env, 'surface_emboss rot') : undefined;
  if ((offsetX !== undefined && !Number.isFinite(offsetX)) || (offsetY !== undefined && !Number.isFinite(offsetY)) || (rotationDeg !== undefined && !Number.isFinite(rotationDeg))) {
    throw new Error('surface_emboss offset_x/offset_y/rot must be finite');
  }
  const sketchNames = kv.sketch !== undefined ? [parseIdent(kv.sketch)] : parseStringOrIdentList(kv.sketches, 'surface_emboss sketches').map((s) => parseIdent(s));
  const sketchIndices: number[] = [];
  let primarySketchOrigin: readonly [number, number, number] | undefined;
  for (const sName of sketchNames) {
    if (!sName) throw new Error('surface_emboss requires valid sketch identifiers');
    const sk = sketches.get(sName);
    if (!sk) throw new Error(`Unknown sketch "${sName}" in surface_emboss`);
    if (sk.isPath) throw new Error(`surface_emboss sketch "${sName}" must be a closed profile sketch`);
    if (!primarySketchOrigin) primarySketchOrigin = sk.plane.origin;
    sketchIndices.push(pushSketchNodeForRef(ctx, sk));
  }
  const slice = ctx.evaluateTargetSlice(targetRec.nodeIdx);
  if (!slice.ok) throw new Error(`surface_emboss cannot inspect "${targetId}": ${slice.errorMessage}`);
  const faces: string[] = [];
  const pushAllBodyFaces = (): void => {
    for (const f of slice.body.mesh.faces) {
      if (!f.name) continue;
      for (const piece of f.name.split('+')) { if (piece && !faces.includes(piece)) faces.push(piece); }
    }
  };
  if (kv.face !== undefined) {
    const fTok = unquote(kv.face).toLowerCase();
    if (fTok === 'all') pushAllBodyFaces();
    else if (fTok === 'curved') {
      for (const p of resolveSurfaceEmbossCurvedFaces(slice.body, targetId, projection, primarySketchOrigin)) if (!faces.includes(p)) faces.push(p);
    } else {
      for (const piece of resolveCurvedFaceOnBody(slice.body, kv.face, targetId, 'surface_emboss', false).split('+')) {
        if (piece && !faces.includes(piece)) faces.push(piece);
      }
    }
  } else if (unquote(kv.faces!).toLowerCase() === 'all') {
    pushAllBodyFaces();
  } else {
    for (const rawItem of parseStringOrIdentList(kv.faces, 'surface_emboss faces')) {
      const resolved = unquote(rawItem).toLowerCase() === 'curved'
        ? resolveSurfaceEmbossCurvedFaces(slice.body, targetId, projection, primarySketchOrigin)
        : resolveCurvedFaceOnBody(slice.body, rawItem, targetId, 'surface_emboss', false).split('+');
      for (const piece of resolved) if (piece && !faces.includes(piece)) faces.push(piece);
    }
  }
  if (faces.length === 0) throw new Error(`surface_emboss found no faces on "${targetId}"`);
  const name = kv.name !== undefined ? unquote(kv.name) : undefined;
  const sigs = buildFaceSigMap(slice.body, faces);
  const node: ModelNode = {
    kind: 'surface-emboss',
    parent: bodyRefOf(targetRec),
    faces,
    ...(kv.sketch !== undefined ? { sketch: sketchIndices[0] } : { sketches: sketchIndices }),
    mode: mode as 'emboss' | 'deboss' | 'split-face',
    ...(depth !== undefined ? { depth } : {}),
    ...(projection ? { projection: projection as 'along-direction' | 'closest-point' | 'wrap' } : {}),
    ...(direction ? { direction } : {}),
    ...(tolerance !== undefined ? { tolerance } : {}),
    ...(tangentChain ? { tangentChain: true } : {}),
    ...(offsetX ? { offsetX } : {}),
    ...(offsetY ? { offsetY } : {}),
    ...(rotationDeg ? { rotationDeg } : {}),
    ...(name ? { name } : {}),
    ...(Object.keys(sigs).length > 0 ? { sigs } : {}),
  } as ModelNode;
  commitBodyNode(node, targetId, outId, targetRec, ctx, localBodies, 'surface_emboss');
}

export function tryEmitWave7dStatement(
  text: string,
  env: Readonly<Record<string, number>>,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  sketches: ReadonlyMap<string, SketchRecord>,
  planes: Map<string, PlaneRecord>,
): boolean {
  let m: RegExpMatchArray | null;
  if ((m = text.match(/^linear_feature_pattern\s+(.+)$/i))) { emitLinearFeaturePattern(m[1], env, ctx, localBodies); return true; }
  if ((m = text.match(/^circular_feature_pattern\s+(.+)$/i))) { emitCircularFeaturePattern(m[1], env, ctx, localBodies); return true; }
  if ((m = text.match(/^fill_feature_pattern\s+(.+)$/i))) { emitFillFeaturePattern(m[1], env, ctx, localBodies); return true; }
  if ((m = text.match(/^curve_feature_pattern\s+(.+)$/i))) { emitCurveFeaturePattern(m[1], env, ctx, localBodies, sketches); return true; }
  if ((m = text.match(/^curve_body_pattern\s+(.+)$/i))) { emitCurveBodyPattern(m[1], env, ctx, localBodies, sketches); return true; }
  if ((m = text.match(/^offset_plane\s+(.+)$/i))) { emitOffsetPlane(m[1], env, ctx, localBodies, planes); return true; }
  if ((m = text.match(/^plane_along_path\s+(.+)$/i))) { emitPlaneAlongPath(m[1], env, ctx, localBodies, sketches, planes); return true; }
  if ((m = text.match(/^plane_at_angle\s+(.+)$/i))) { emitPlaneAtAngle(m[1], env, ctx, localBodies, sketches, planes); return true; }
  if ((m = text.match(/^three_point_plane\s+(.+)$/i))) { emitThreePointPlane(m[1], env, ctx, planes); return true; }
  if ((m = text.match(/^tangent_plane\s+(.+)$/i))) { emitTangentPlane(m[1], env, ctx, localBodies, planes); return true; }
  if ((m = text.match(/^face_knurl\s+(.+)$/i))) { emitFaceKnurl(m[1], env, ctx, localBodies); return true; }
  if ((m = text.match(/^face_thread\s+(.+)$/i))) { emitFaceThread(m[1], env, ctx, localBodies); return true; }
  if ((m = text.match(/^surface_emboss\s+(.+)$/i))) { emitSurfaceEmboss(m[1], env, ctx, localBodies, sketches); return true; }
  return false;
}
