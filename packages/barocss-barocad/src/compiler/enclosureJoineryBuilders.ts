import { faceCentroidOfMesh } from '../sharedHelpers.js';
import { emitProbeAndPush, splitTargetAndAsAlias } from './builderSharedHelpers.js';
import type { ConnectorRow, ConnectorSection } from '@barocss/cad';
import type { ModelNode } from '@barocss/cad-model/doc';
import { assertCommandSpecKeys } from './commandSpec.js';
import {
  assertAllowedKvKeys,
  dot3,
  evalAngleExpr,
  evalLengthExpr,
  evalScalarExpr,
  parseAngleVec3,
  parseIdent,
  parseKvArgs,
  parseQuotedString,
  parseStrictBool,
  parseVec3,
  splitTopLevelCommas,
} from './parseHelpers.js';
import { SHEET_DIR_VECTORS } from './sheetEdgeFrame.js';
import { resolveCylinderFaceOnTarget, resolveDogboneEdges } from './semanticRefHelpers.js';
import { evaluateFaceSelectorDsl, isFaceSelectorDsl } from './selectorDsl.js';
import {
  SHELL_OPEN_DIRS,
  type BodyRecord,
  type GeometryScopeSpec,
  type SliceBody,
  type SliceEvaluatorContext,
} from './types.js';

export type BarocadConnectorRow = ConnectorRow;

export const WAVE7C_DIR_VECTORS: Readonly<Record<string, readonly [number, number, number]>> = {
  top: [0, 0, 1],
  floor: [0, 0, 1],
  bottom: [0, 0, -1],
  front: [1, 0, 0],
  back: [-1, 0, 0],
  left: [0, 1, 0],
  right: [0, -1, 0],
};

export function unquoteStr(raw: string): string {
  return (parseQuotedString(raw) ?? raw).trim();
}

export function splitPairAndAsAlias(
  aId: string,
  bId: string,
  rawRest: string,
  construct: string,
): { rest: string; aliasId: string } {
  if (aId === bId) throw new Error(`${construct} requires two distinct plates`);
  let rest = rawRest.trim();
  let aliasId = aId;
  const asM = rest.match(/\bas\s+([A-Za-z_][A-Za-z0-9_]*)\s*$/i);
  if (asM && asM.index !== undefined) {
    aliasId = asM[1];
    rest = rest.slice(0, asM.index).trim();
  }
  return { rest, aliasId };
}

export function resolvePlanarTargetFaceWithSlice(
  ctx: SliceEvaluatorContext,
  target: BodyRecord,
  rawFace: string | undefined,
  targetId: string,
  construct: string,
): { body: SliceBody; faceInfo: { name: string; centroid: [number, number, number]; normal?: [number, number, number] } } {
  const slice = ctx.evaluateTargetSlice(target.nodeIdx);
  if (!slice.ok) throw new Error(`${construct} failed on "${targetId}": ${slice.errorMessage}`);
  return {
    body: slice.body,
    faceInfo: resolvePlanarSemanticFace(slice.body, rawFace ?? 'top', targetId, construct),
  };
}

export function resolvePlanarTargetFace(
  ctx: SliceEvaluatorContext,
  target: BodyRecord,
  rawFace: string | undefined,
  targetId: string,
  construct: string,
): { name: string; centroid: [number, number, number]; normal?: [number, number, number] } {
  return resolvePlanarTargetFaceWithSlice(ctx, target, rawFace, targetId, construct).faceInfo;
}

function projectPointToFaceUV(
  p: readonly [number, number, number],
  normal?: readonly [number, number, number],
): [number, number] {
  if (!normal) return [p[0], p[1]];
  const ax = Math.abs(normal[0]);
  const ay = Math.abs(normal[1]);
  const az = Math.abs(normal[2]);
  if (ax > 1 - 1e-6) return [p[1], p[2]];
  if (ay > 1 - 1e-6) return [p[0], p[2]];
  if (az > 1 - 1e-6) return [p[0], p[1]];
  const h = Math.hypot(normal[0], normal[1]);
  const uAxis: [number, number, number] = h > 1e-9 ? [-normal[1] / h, normal[0] / h, 0] : [1, 0, 0];
  const vAxis: [number, number, number] = [
    normal[1] * uAxis[2] - normal[2] * uAxis[1],
    normal[2] * uAxis[0] - normal[0] * uAxis[2],
    normal[0] * uAxis[1] - normal[1] * uAxis[0],
  ];
  const d = p[0] * normal[0] + p[1] * normal[1] + p[2] * normal[2];
  const rel: [number, number, number] = [p[0] - normal[0] * d, p[1] - normal[1] * d, p[2] - normal[2] * d];
  return [dot3(rel, uAxis), dot3(rel, vAxis)];
}

function defaultFaceCenter2D(face: { centroid: readonly [number, number, number]; normal?: readonly [number, number, number] }): [number, number] {
  return projectPointToFaceUV(face.centroid, face.normal);
}

function computePlanarFaceUVBounds(
  body: SliceBody,
  faceName: string,
  normal?: readonly [number, number, number],
): { minU: number; maxU: number; minV: number; maxV: number } | null {
  const base = faceName.split('#')[0];
  const matchedIndices = new Set<number>();
  for (let i = 0; i < body.mesh.faces.length; i++) {
    const nm = body.mesh.faces[i].name;
    if (nm && (nm === faceName || nm.split('#')[0] === base)) matchedIndices.add(i);
  }
  if (matchedIndices.size === 0) return null;
  const pos = body.mesh.positions;
  const fids = body.mesh.faceOfVertex;
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  const vCount = Math.floor(pos.length / 3);
  for (let vi = 0; vi < vCount; vi++) {
    if (fids && !matchedIndices.has(fids[vi])) continue;
    const [u, v] = projectPointToFaceUV([pos[vi * 3], pos[vi * 3 + 1], pos[vi * 3 + 2]], normal);
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  if (!Number.isFinite(minU) || !Number.isFinite(minV)) return null;
  return { minU, maxU, minV, maxV };
}

function resolveEnclosureCutoutCenter2D(
  body: SliceBody,
  faceInfo: { name: string; centroid: readonly [number, number, number]; normal?: readonly [number, number, number] },
  rawAt: string | undefined,
  env: Readonly<Record<string, number>>,
  label: string,
): [number, number] {
  const fallback = defaultFaceCenter2D(faceInfo);
  if (rawAt === undefined) return fallback;
  const uv = parseCenter2D(rawAt, env, fallback, label);
  const bounds = computePlanarFaceUVBounds(body, faceInfo.name, faceInfo.normal);
  if (!bounds) return uv;
  const eps = 1e-4;
  const inBounds = (u: number, v: number): boolean =>
    u >= bounds.minU - eps && u <= bounds.maxU + eps && v >= bounds.minV - eps && v <= bounds.maxV + eps;
  if (inBounds(uv[0], uv[1])) return uv;
  const shifted: [number, number] = [
    Number((fallback[0] + uv[0]).toFixed(6)),
    Number((fallback[1] + uv[1]).toFixed(6)),
  ];
  if (inBounds(shifted[0], shifted[1])) return shifted;
  return uv;
}

export { splitTargetAndAsAlias };

export function parseOptionalAsId(
  kv: Record<string, string>,
  fallbackAlias: string,
  targetId: string,
  localBodies: ReadonlyMap<string, BodyRecord>,
): string {
  if (kv.as !== undefined && fallbackAlias !== targetId) {
    throw new Error('Specify alias either with trailing "as <id>" or "as=<id>", not both');
  }
  const rawAs = kv.as !== undefined ? unquoteStr(kv.as) : fallbackAlias;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(rawAs)) {
    throw new Error(`Invalid alias identifier "${rawAs}"`);
  }
  if (rawAs !== targetId && localBodies.has(rawAs)) {
    throw new Error(`Duplicate body identifier "${rawAs}" in the same scope`);
  }
  return rawAs;
}

export function assertUniqueId(id: string, localBodies: ReadonlyMap<string, BodyRecord>, construct: string): void {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(id)) {
    throw new Error(`Invalid identifier "${id}" in ${construct}`);
  }
  if (localBodies.has(id)) {
    throw new Error(`Duplicate body identifier "${id}" in the same scope`);
  }
}

export function finalizeTargetModifier(
  localBodies: Map<string, BodyRecord>,
  targetId: string,
  aliasId: string,
  target: BodyRecord,
  newNodeIdx: number,
): void {
  if (aliasId === targetId) {
    localBodies.set(targetId, { ...target, nodeIdx: newNodeIdx, side: 'solid', loftMeta: undefined });
  } else {
    target.consumed = true;
    localBodies.set(aliasId, { ...target, nodeIdx: newNodeIdx, rootIdx: newNodeIdx, side: 'solid', consumed: false, loftMeta: undefined });
  }
}

export function parseStrictPositiveLength(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  label: string,
): number {
  if (raw === undefined) throw new Error(`${label} is required`);
  const val = evalLengthExpr(raw, env, label);
  if (!Number.isFinite(val) || val <= 0) {
    throw new Error(`${label} must be a finite positive length, got ${raw}`);
  }
  return val;
}

export function parseNonNegativeLength(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  fallback: number,
  label: string,
): number {
  if (raw === undefined) return fallback;
  const val = evalLengthExpr(raw, env, label);
  if (!Number.isFinite(val) || val < 0) {
    throw new Error(`${label} must be a finite non-negative length, got ${raw}`);
  }
  return val;
}

export function parseStrictIntInRange(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  fallback: number | undefined,
  min: number,
  max: number,
  label: string,
): number {
  if (raw === undefined) {
    if (fallback !== undefined) return fallback;
    throw new Error(`${label} is required`);
  }
  const val = evalScalarExpr(raw, env, label);
  if (!Number.isFinite(val) || Math.abs(val - Math.round(val)) > 1e-6) {
    throw new Error(`${label} must be an integer in [${min}, ${max}], got "${raw}"`);
  }
  const n = Math.round(val);
  if (n < min || n > max) {
    throw new Error(`${label} must be in [${min}, ${max}], got ${n}`);
  }
  return n;
}

export function parseCenter2D(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  fallback: [number, number],
  label: string,
): [number, number] {
  if (raw === undefined) return fallback;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error(`Invalid ${label} "${raw}" (expected [u, v])`);
  }
  const parts = splitTopLevelCommas(trimmed.slice(1, -1));
  if (parts.length !== 2) {
    throw new Error(`${label} must have 2 coordinates [u, v], got "${raw}"`);
  }
  const u = evalLengthExpr(parts[0].trim(), env, `${label}[0]`);
  const v = evalLengthExpr(parts[1].trim(), env, `${label}[1]`);
  if (!Number.isFinite(u) || !Number.isFinite(v)) {
    throw new Error(`${label} coordinates must be finite, got "${raw}"`);
  }
  return [u, v];
}

export { faceCentroidOfMesh };

export function resolvePlanarSemanticFace(
  body: SliceBody,
  rawFace: string,
  targetId: string,
  construct: string,
): { name: string; centroid: [number, number, number]; normal?: [number, number, number] } {
  const cleaned = unquoteStr(rawFace);
  if (isFaceSelectorDsl(cleaned)) {
    const matchedName = evaluateFaceSelectorDsl(body.mesh, cleaned, targetId, construct)[0];
    return resolvePlanarSemanticFace(body, matchedName, targetId, construct);
  }
  const lower = cleaned.toLowerCase();
  const dirVec = WAVE7C_DIR_VECTORS[lower] ?? SHELL_OPEN_DIRS[lower] ?? SHEET_DIR_VECTORS[lower];
  if (dirVec) {
    const preferInner = lower === 'floor';
    let bestName: string | undefined;
    let bestCentroid: [number, number, number] = [0, 0, 0];
    let bestNormal: [number, number, number] | undefined;
    let bestProj = preferInner ? Infinity : -Infinity;
    for (let i = 0; i < body.mesh.faces.length; i++) {
      const f = body.mesh.faces[i];
      if (!f.name || f.kind !== 'plane' || !f.normal) continue;
      if (dot3(f.normal, dirVec) < 0.85) continue;
      const c = f.centroid ? [f.centroid[0], f.centroid[1], f.centroid[2]] as [number, number, number] : faceCentroidOfMesh(body, i);
      const proj = dot3(c, dirVec);
      if (bestName === undefined || (preferInner ? proj < bestProj : proj > bestProj)) {
        bestName = f.name;
        bestCentroid = c;
        bestNormal = [f.normal[0], f.normal[1], f.normal[2]];
        bestProj = proj;
      }
    }
    if (!bestName) {
      throw new Error(`${construct} could not find a planar "${lower}" face on "${targetId}"`);
    }
    return { name: bestName, centroid: bestCentroid, ...(bestNormal ? { normal: bestNormal } : {}) };
  }
  const exactIdx = body.mesh.faces.findIndex((f) => f.name === cleaned);
  if (exactIdx >= 0) {
    const f = body.mesh.faces[exactIdx];
    const c = f.centroid ? [f.centroid[0], f.centroid[1], f.centroid[2]] as [number, number, number] : faceCentroidOfMesh(body, exactIdx);
    const normal = f.normal ? [f.normal[0], f.normal[1], f.normal[2]] as [number, number, number] : undefined;
    return { name: f.name!, centroid: c, ...(normal ? { normal } : {}) };
  }
  const reqNorm = cleaned.replace(/\bn\d+(?=(?:_p\d+)?\.)/g, 'n*');
  const reqBase = reqNorm.replace(/#\d+$/, '');
  const matches: number[] = [];
  for (let i = 0; i < body.mesh.faces.length; i++) {
    const nm = body.mesh.faces[i].name;
    if (!nm) continue;
    const nrm = nm.replace(/\bn\d+(?=(?:_p\d+)?\.)/g, 'n*');
    if (nrm === reqNorm || nrm.replace(/#\d+$/, '') === reqBase) matches.push(i);
  }
  const uniqueBases = new Set(matches.map((idx) => body.mesh.faces[idx].name!.replace(/#\d+$/, '')));
  if (uniqueBases.size === 1) {
    const idx = matches[0];
    const f = body.mesh.faces[idx];
    const c = f.centroid ? [f.centroid[0], f.centroid[1], f.centroid[2]] as [number, number, number] : faceCentroidOfMesh(body, idx);
    const normal = f.normal ? [f.normal[0], f.normal[1], f.normal[2]] as [number, number, number] : undefined;
    return { name: f.name!, centroid: c, ...(normal ? { normal } : {}) };
  }
  throw new Error(`${construct} could not find planar face "${cleaned}" on "${targetId}"`);
}

export function resolveDirOpt(raw: string | undefined, construct: string): 'up' | 'down' | undefined {
  if (raw === undefined) return undefined;
  const v = unquoteStr(raw).toLowerCase();
  if (v === 'up' || v === 'down') return v;
  throw new Error(`Invalid ${construct} dir "${raw}" (expected up | down)`);
}

function parseBoolOpt(raw: string | undefined, fallback: boolean | undefined, label: string): boolean | undefined {
  if (raw === undefined) return fallback;
  return parseStrictBool(raw, label, false);
}

function parseConnectorSection(
  shapeRaw: string | undefined,
  w: number,
  h: number,
  r: number | undefined,
  label: string,
): ConnectorSection {
  const shape = shapeRaw ? unquoteStr(shapeRaw).toLowerCase() : 'stadium';
  if (shape !== 'stadium' && shape !== 'rect' && shape !== 'round') {
    throw new Error(`Invalid ${label} shape "${shapeRaw}" (expected stadium | rect | round)`);
  }
  if (r !== undefined && (!Number.isFinite(r) || r <= 0)) {
    throw new Error(`${label} corner radius must be positive, got ${r}`);
  }
  return {
    shape,
    width: w,
    height: h,
    ...(r !== undefined ? { cornerRadius: r } : {}),
  };
}

function registerOrVerifyConnectorRow(
  connectorRowsMap: Map<string, BarocadConnectorRow>,
  row: BarocadConnectorRow,
): BarocadConnectorRow {
  const existing = connectorRowsMap.get(row.id);
  if (existing) {
    if (JSON.stringify(existing) !== JSON.stringify(row)) {
      throw new Error(`Conflicting connector row definition for id "${row.id}"`);
    }
    return existing;
  }
  connectorRowsMap.set(row.id, row);
  return row;
}

const VALID_CONNECTOR_OPENING_KEYS = new Set(['w', 'h', 'depth', 'shape', 'r', 'body_w', 'body_h', 'body_len', 'body_shape', 'body_r', 'keepout_margin', 'keepout_depth', 'name', 'row', 'at', 'rot', 'face', 'as']);
const VALID_CONNECTOR_BODY_KEYS = new Set(['opening', 'at', 'rot', 'color', 'material']);
const VALID_PANEL_CUTOUT_KEYS = new Set(['style', 'd', 'flat', 'key_w', 'key_d', 'mount_d', 'mount_spacing', 'depth', 'angle', 'at', 'face', 'as']);
const VALID_KEYHOLE_SLOT_KEYS = new Set(['style', 'head_d', 'neck_w', 'len', 'depth', 'ledge', 'angle', 'at', 'face', 'as']);
const VALID_CAPTIVE_NUT_KEYS = new Set(['entry', 'af', 'nut_d', 'bolt_d', 'seat', 'len', 'depth', 'angle', 'at', 'face', 'as']);
const VALID_CRUSH_RIB_KEYS = new Set(['count', 'profile', 'h', 'w', 'lead_in', 'len', 'offset', 'angle', 'end', 'face', 'as']);
const VALID_DOGBONE_KEYS = new Set(['bit_d', 'style', 'edges', 'edge', 'faces', 'flip', 'as']);
const VALID_TAB_AND_SLOT_KEYS = new Set(['edge', 'face', 'len', 'h', 'count', 'pitch', 'offset', 'clearance', 'through', 'depth', 'as']);

/**
 * Compiles Wave 7C enclosure, joinery, and T-slot DSL statements into native `@barocss/cad-model` nodes.
 */
export function tryEmitEnclosureJoineryStatement(
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  connectorRowsMap: Map<string, BarocadConnectorRow>,
): boolean {
  let m: RegExpMatchArray | null;

  if ((m = text.match(/^cable_grommet\s+(.+)$/i))) {
    const { targetId, aliasId, rest } = splitTargetAndAsAlias(m[1], 'cable_grommet');
    const target = localBodies.get(targetId);
    if (!target || target.consumed) throw new Error(`Unknown body "${targetId}" in cable_grommet`);
    const kv = parseKvArgs(rest);
    assertCommandSpecKeys(kv, 'cable_grommet');
    const outId = parseOptionalAsId(kv, aliasId, targetId, localBodies);
    const style = kv.style ? unquoteStr(kv.style).toLowerCase() : 'round';
    if (style !== 'round' && style !== 'slot' && style !== 'twin') {
      throw new Error(`Invalid cable_grommet style "${kv.style}" (expected round | slot | twin)`);
    }
    const boreDiameter = parseStrictPositiveLength(kv.bore, env, 'cable_grommet bore');
    const span = kv.span !== undefined ? parseStrictPositiveLength(kv.span, env, 'cable_grommet span') : undefined;
    const flangeDiameter = kv.flange_d !== undefined ? parseNonNegativeLength(kv.flange_d, env, 0, 'cable_grommet flange_d') : undefined;
    const flangeDepth = kv.flange_depth !== undefined ? parseNonNegativeLength(kv.flange_depth, env, 0, 'cable_grommet flange_depth') : undefined;
    const collarHeight = kv.collar_h !== undefined ? parseNonNegativeLength(kv.collar_h, env, 0, 'cable_grommet collar_h') : undefined;
    const collarWall = kv.collar_wall !== undefined ? parseStrictPositiveLength(kv.collar_wall, env, 'cable_grommet collar_wall') : undefined;
    const depth = kv.depth !== undefined ? parseStrictPositiveLength(kv.depth, env, 'cable_grommet depth') : undefined;
    const angle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'cable_grommet angle') : undefined;
    const { body: cgBody, faceInfo } = resolvePlanarTargetFaceWithSlice(ctx, target, kv.face, targetId, 'cable_grommet');
    const center = resolveEnclosureCutoutCenter2D(cgBody, faceInfo, kv.at, env, 'cable_grommet at');
    const face = faceInfo.name;
    const node: ModelNode = {
      kind: 'cable-grommet',
      parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
      face,
      center,
      ...(kv.style !== undefined ? { style } : {}),
      boreDiameter,
      ...(span !== undefined ? { span } : {}),
      ...(flangeDiameter !== undefined ? { flangeDiameter } : {}),
      ...(flangeDepth !== undefined ? { flangeDepth } : {}),
      ...(collarHeight !== undefined ? { collarHeight } : {}),
      ...(collarWall !== undefined ? { collarWall } : {}),
      ...(depth !== undefined ? { depth } : {}),
      ...(angle !== undefined ? { angle } : {}),
    };
    const idx = emitProbeAndPush(ctx, node, 'cable_grommet');
    finalizeTargetModifier(localBodies, targetId, outId, target, idx);
    return true;
  }

  if ((m = text.match(/^connector_opening\s+(.+)$/i))) {
    const { targetId, aliasId, rest } = splitTargetAndAsAlias(m[1], 'connector_opening');
    const target = localBodies.get(targetId);
    if (!target || target.consumed) throw new Error(`Unknown body "${targetId}" in connector_opening`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_CONNECTOR_OPENING_KEYS, 'connector_opening');
    const outId = parseOptionalAsId(kv, aliasId, targetId, localBodies);
    const w = parseStrictPositiveLength(kv.w, env, 'connector_opening w');
    const h = parseStrictPositiveLength(kv.h, env, 'connector_opening h');
    const depth = parseStrictPositiveLength(kv.depth, env, 'connector_opening depth');
    const r = kv.r !== undefined ? parseStrictPositiveLength(kv.r, env, 'connector_opening r') : undefined;
    const openingSec = parseConnectorSection(kv.shape, w, h, r, 'connector_opening');
    const hasBody = kv.body_w !== undefined || kv.body_h !== undefined || kv.body_len !== undefined;
    let bodySec: ConnectorRow['body'] | undefined;
    if (hasBody) {
      const bw = parseStrictPositiveLength(kv.body_w, env, 'connector_opening body_w');
      const bh = parseStrictPositiveLength(kv.body_h, env, 'connector_opening body_h');
      const bl = parseStrictPositiveLength(kv.body_len, env, 'connector_opening body_len');
      const br = kv.body_r !== undefined ? parseStrictPositiveLength(kv.body_r, env, 'connector_opening body_r') : undefined;
      bodySec = { ...parseConnectorSection(kv.body_shape ?? kv.shape, bw, bh, br, 'connector_opening body'), length: bl };
    }
    const hasKo = kv.keepout_margin !== undefined || kv.keepout_depth !== undefined;
    let keepOut: ConnectorRow['keepOut'] | undefined;
    if (hasKo) {
      const margin = parseNonNegativeLength(kv.keepout_margin, env, 0, 'connector_opening keepout_margin');
      const koDepth = parseStrictPositiveLength(kv.keepout_depth, env, 'connector_opening keepout_depth');
      keepOut = { margin, depth: koDepth };
    }
    const rowId = kv.row !== undefined
      ? unquoteStr(kv.row)
      : `conn_${openingSec.shape}_${Math.round(w * 1e6)}_${Math.round(h * 1e6)}_${Math.round(depth * 1e6)}${r !== undefined ? `_r${Math.round(r * 1e6)}` : ''}${bodySec ? `_b${Math.round(bodySec.width * 1e6)}x${Math.round(bodySec.height * 1e6)}x${Math.round(bodySec.length * 1e6)}_${bodySec.shape}` : ''}${keepOut ? `_k${Math.round(keepOut.margin * 1e6)}x${Math.round(keepOut.depth * 1e6)}` : ''}`;
    if (!rowId) throw new Error('connector_opening row id must be non-empty');
    const rowName = kv.name !== undefined ? unquoteStr(kv.name) : undefined;
    registerOrVerifyConnectorRow(connectorRowsMap, {
      id: rowId,
      ...(rowName ? { name: rowName } : {}),
      opening: { ...openingSec, depth },
      ...(bodySec ? { body: bodySec } : {}),
      ...(keepOut ? { keepOut } : {}),
      estimate: true,
    });
    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) throw new Error(`connector_opening failed on "${targetId}": ${slice.errorMessage}`);
    const rotation = kv.rot !== undefined ? evalAngleExpr(kv.rot, env, 'connector_opening rot') : undefined;
    const buildConnNode = (fInfo: { name: string; centroid: [number, number, number] }): ModelNode => ({
      kind: 'connector-opening',
      parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
      face: fInfo.name,
      row: rowId,
      center: kv.at !== undefined
        ? parseVec3(kv.at, env, fInfo.centroid, 'length', 'connector_opening at')
        : fInfo.centroid,
      ...(rotation !== undefined ? { rotation } : {}),
    });
    let node: ModelNode;
    if (kv.face !== undefined) {
      const faceInfo = resolvePlanarSemanticFace(slice.body, kv.face, targetId, 'connector_opening');
      node = buildConnNode(faceInfo);
    } else {
      // Default to 'top' when solid, but automatically fall back to the largest planar side/bottom wall
      // when 'top' is an open shell rim whose centroid cuts 0 mm^3 (#6542).
      const topInfo = (() => {
        try { return resolvePlanarSemanticFace(slice.body, 'top', targetId, 'connector_opening'); } catch { return null; }
      })();
      let chosenNode: ModelNode | undefined;
      if (topInfo) {
        const topNode = buildConnNode(topInfo);
        if (ctx.tryExtraNodeSlice(topNode).ok) chosenNode = topNode;
      }
      if (!chosenNode) {
        const wallCandidates: Array<{ info: { name: string; centroid: [number, number, number] }; area: number }> = [];
        for (const dir of ['front', 'back', 'right', 'left', 'bottom'] as const) {
          try {
            const info = resolvePlanarSemanticFace(slice.body, dir, targetId, 'connector_opening');
            if (wallCandidates.some((c) => c.info.name === info.name)) continue;
            const df = slice.body.mesh.faces.find((f) => f.name === info.name);
            wallCandidates.push({ info, area: df?.area ?? 0 });
          } catch {
            // candidate direction absent on target solid
          }
        }
        wallCandidates.sort((a, b) => b.area - a.area);
        for (const cand of wallCandidates) {
          const candNode = buildConnNode(cand.info);
          if (ctx.tryExtraNodeSlice(candNode).ok) {
            chosenNode = candNode;
            break;
          }
        }
      }
      node = chosenNode ?? buildConnNode(topInfo ?? resolvePlanarSemanticFace(slice.body, 'top', targetId, 'connector_opening'));
    }
    const idx = emitProbeAndPush(ctx, node, 'connector_opening');
    finalizeTargetModifier(localBodies, targetId, outId, target, idx);
    return true;
  }

  if ((m = text.match(/^connector_body\s+([A-Za-z_][A-Za-z0-9_]*)\s+(.+)$/i))) {
    const id = m[1];
    assertUniqueId(id, localBodies, 'connector_body');
    const kv = parseKvArgs(m[2]);
    assertAllowedKvKeys(kv, VALID_CONNECTOR_BODY_KEYS, 'connector_body');
    const openingId = parseIdent(kv.opening);
    if (!openingId) throw new Error('connector_body requires opening=<openingBodyId>');
    const openingRec = localBodies.get(openingId);
    if (!openingRec) throw new Error(`Unknown connector_opening "${openingId}" in connector_body`);
    let openingIdx = openingRec.nodeIdx;
    while (openingIdx >= 0 && openingIdx < ctx.nodes.length) {
      const cand = ctx.nodes[openingIdx];
      if (cand?.kind === 'translate' || cand?.kind === 'rotate') {
        openingIdx = cand.parent.node;
      } else {
        break;
      }
    }
    const openingNode = ctx.nodes[openingIdx];
    if (!openingNode || openingNode.kind !== 'connector-opening') {
      throw new Error(`connector_body opening "${openingId}" must reference a connector_opening body`);
    }
    const row = connectorRowsMap.get(openingNode.row);
    if (!row?.body) {
      throw new Error(`connector_body requires opening "${openingId}" to define body_w/body_h/body_len`);
    }
    const node: ModelNode = { kind: 'connector-body', opening: openingIdx };
    const rootIdx = emitProbeAndPush(ctx, node, 'connector_body');
    const finalIdx = ctx.applyTransforms(
      rootIdx,
      parseAngleVec3(kv.rot, env, [0, 0, 0], 'connector_body rot'),
      parseVec3(kv.at, env, [0, 0, 0], 'length', 'connector_body at'),
    );
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: finalIdx, rootIdx, color: look.color, material: look.material });
    return true;
  }

  if ((m = text.match(/^panel_cutout\s+(.+)$/i))) {
    const { targetId, aliasId, rest } = splitTargetAndAsAlias(m[1], 'panel_cutout');
    const target = localBodies.get(targetId);
    if (!target || target.consumed) throw new Error(`Unknown body "${targetId}" in panel_cutout`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_PANEL_CUTOUT_KEYS, 'panel_cutout');
    const outId = parseOptionalAsId(kv, aliasId, targetId, localBodies);
    const style = kv.style ? unquoteStr(kv.style).toLowerCase() : 'double-d';
    if (style !== 'double-d' && style !== 'd-flat' && style !== 'keyed') {
      throw new Error(`Invalid panel_cutout style "${kv.style}" (expected double-d | d-flat | keyed)`);
    }
    const diameter = parseStrictPositiveLength(kv.d, env, 'panel_cutout d');
    const flatSpan = kv.flat !== undefined ? parseStrictPositiveLength(kv.flat, env, 'panel_cutout flat') : undefined;
    const keyWidth = kv.key_w !== undefined ? parseStrictPositiveLength(kv.key_w, env, 'panel_cutout key_w') : undefined;
    const keyDepth = kv.key_d !== undefined ? parseStrictPositiveLength(kv.key_d, env, 'panel_cutout key_d') : undefined;
    const mountHoleDiameter = kv.mount_d !== undefined ? parseNonNegativeLength(kv.mount_d, env, 0, 'panel_cutout mount_d') : undefined;
    const mountHoleSpacing = kv.mount_spacing !== undefined ? parseStrictPositiveLength(kv.mount_spacing, env, 'panel_cutout mount_spacing') : undefined;
    const depth = kv.depth !== undefined ? parseStrictPositiveLength(kv.depth, env, 'panel_cutout depth') : undefined;
    const angle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'panel_cutout angle') : undefined;
    const { body: pcBody, faceInfo: pcFaceInfo } = resolvePlanarTargetFaceWithSlice(ctx, target, kv.face, targetId, 'panel_cutout');
    const center = resolveEnclosureCutoutCenter2D(pcBody, pcFaceInfo, kv.at, env, 'panel_cutout at');
    const face = pcFaceInfo.name;
    const node: ModelNode = {
      kind: 'panel-cutout',
      parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
      face,
      center,
      ...(kv.style !== undefined ? { style } : {}),
      diameter,
      ...(flatSpan !== undefined ? { flatSpan } : {}),
      ...(keyWidth !== undefined ? { keyWidth } : {}),
      ...(keyDepth !== undefined ? { keyDepth } : {}),
      ...(mountHoleDiameter !== undefined ? { mountHoleDiameter } : {}),
      ...(mountHoleSpacing !== undefined ? { mountHoleSpacing } : {}),
      ...(depth !== undefined ? { depth } : {}),
      ...(angle !== undefined ? { angle } : {}),
    };
    const idx = emitProbeAndPush(ctx, node, 'panel_cutout');
    finalizeTargetModifier(localBodies, targetId, outId, target, idx);
    return true;
  }

  if ((m = text.match(/^keyhole_slot\s+(.+)$/i))) {
    const { targetId, aliasId, rest } = splitTargetAndAsAlias(m[1], 'keyhole_slot');
    const target = localBodies.get(targetId);
    if (!target || target.consumed) throw new Error(`Unknown body "${targetId}" in keyhole_slot`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_KEYHOLE_SLOT_KEYS, 'keyhole_slot');
    const outId = parseOptionalAsId(kv, aliasId, targetId, localBodies);
    const style = kv.style ? unquoteStr(kv.style).toLowerCase() : 'through';
    if (style !== 'through' && style !== 'stepped') {
      throw new Error(`Invalid keyhole_slot style "${kv.style}" (expected through | stepped)`);
    }
    const headDiameter = parseStrictPositiveLength(kv.head_d, env, 'keyhole_slot head_d');
    const neckWidth = parseStrictPositiveLength(kv.neck_w, env, 'keyhole_slot neck_w');
    if (neckWidth >= headDiameter) {
      throw new Error(`keyhole_slot neck_w (${neckWidth}) must be strictly smaller than head_d (${headDiameter})`);
    }
    const slotLength = parseStrictPositiveLength(kv.len, env, 'keyhole_slot len');
    const depth = kv.depth !== undefined ? parseStrictPositiveLength(kv.depth, env, 'keyhole_slot depth') : undefined;
    const ledgeThickness = kv.ledge !== undefined ? parseStrictPositiveLength(kv.ledge, env, 'keyhole_slot ledge') : undefined;
    const angle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'keyhole_slot angle') : undefined;
    const { body: ksBody, faceInfo: ksFaceInfo } = resolvePlanarTargetFaceWithSlice(ctx, target, kv.face, targetId, 'keyhole_slot');
    const center = resolveEnclosureCutoutCenter2D(ksBody, ksFaceInfo, kv.at, env, 'keyhole_slot at');
    const face = ksFaceInfo.name;
    const node: ModelNode = {
      kind: 'keyhole-slot',
      parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
      face,
      center,
      ...(kv.style !== undefined ? { style } : {}),
      headDiameter,
      neckWidth,
      slotLength,
      ...(depth !== undefined ? { depth } : {}),
      ...(ledgeThickness !== undefined ? { ledgeThickness } : {}),
      ...(angle !== undefined ? { angle } : {}),
    };
    const idx = emitProbeAndPush(ctx, node, 'keyhole_slot');
    finalizeTargetModifier(localBodies, targetId, outId, target, idx);
    return true;
  }

  if ((m = text.match(/^captive_nut_slot\s+(.+)$/i))) {
    const { targetId, aliasId, rest } = splitTargetAndAsAlias(m[1], 'captive_nut_slot');
    const target = localBodies.get(targetId);
    if (!target || target.consumed) throw new Error(`Unknown body "${targetId}" in captive_nut_slot`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_CAPTIVE_NUT_KEYS, 'captive_nut_slot');
    const outId = parseOptionalAsId(kv, aliasId, targetId, localBodies);
    const entry = kv.entry ? unquoteStr(kv.entry).toLowerCase() : 'top';
    if (entry !== 'top' && entry !== 'side') {
      throw new Error(`Invalid captive_nut_slot entry "${kv.entry}" (expected top | side)`);
    }
    const acrossFlats = parseStrictPositiveLength(kv.af, env, 'captive_nut_slot af');
    const nutDepth = parseStrictPositiveLength(kv.nut_d, env, 'captive_nut_slot nut_d');
    const boltDiameter = kv.bolt_d !== undefined ? parseNonNegativeLength(kv.bolt_d, env, 0, 'captive_nut_slot bolt_d') : undefined;
    const seatDepth = kv.seat !== undefined ? parseStrictPositiveLength(kv.seat, env, 'captive_nut_slot seat') : undefined;
    const slotLength = kv.len !== undefined ? parseStrictPositiveLength(kv.len, env, 'captive_nut_slot len') : undefined;
    const depth = kv.depth !== undefined ? parseStrictPositiveLength(kv.depth, env, 'captive_nut_slot depth') : undefined;
    const angle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'captive_nut_slot angle') : undefined;
    const { body: cnsBody, faceInfo: cnsFaceInfo } = resolvePlanarTargetFaceWithSlice(ctx, target, kv.face, targetId, 'captive_nut_slot');
    const center = resolveEnclosureCutoutCenter2D(cnsBody, cnsFaceInfo, kv.at, env, 'captive_nut_slot at');
    const face = cnsFaceInfo.name;
    const node: ModelNode = {
      kind: 'captive-nut-slot',
      parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
      face,
      center,
      ...(kv.entry !== undefined ? { entry } : {}),
      acrossFlats,
      nutDepth,
      ...(boltDiameter !== undefined ? { boltDiameter } : {}),
      ...(seatDepth !== undefined ? { seatDepth } : {}),
      ...(slotLength !== undefined ? { slotLength } : {}),
      ...(depth !== undefined ? { depth } : {}),
      ...(angle !== undefined ? { angle } : {}),
    };
    const idx = emitProbeAndPush(ctx, node, 'captive_nut_slot');
    finalizeTargetModifier(localBodies, targetId, outId, target, idx);
    return true;
  }

  if ((m = text.match(/^living_hinge\s+(.+)$/i))) {
    const { targetId, aliasId, rest } = splitTargetAndAsAlias(m[1], 'living_hinge');
    const target = localBodies.get(targetId);
    if (!target || target.consumed) throw new Error(`Unknown body "${targetId}" in living_hinge`);
    const kv = parseKvArgs(rest);
    assertCommandSpecKeys(kv, 'living_hinge');
    const outId = parseOptionalAsId(kv, aliasId, targetId, localBodies);
    const pattern = kv.pattern ? unquoteStr(kv.pattern).toLowerCase() : 'staggered';
    if (pattern !== 'staggered' && pattern !== 'straight' && pattern !== 'lattice') {
      throw new Error(`Invalid living_hinge pattern "${kv.pattern}" (expected staggered | straight | lattice)`);
    }
    const hingeLength = parseStrictPositiveLength(kv.len, env, 'living_hinge len');
    const hingeWidth = parseStrictPositiveLength(kv.w, env, 'living_hinge w');
    const slitWidth = parseStrictPositiveLength(kv.slit_w, env, 'living_hinge slit_w');
    const slitPitch = parseStrictPositiveLength(kv.pitch, env, 'living_hinge pitch');
    const bridgeWidth = parseStrictPositiveLength(kv.bridge, env, 'living_hinge bridge');
    const depth = kv.depth !== undefined ? parseStrictPositiveLength(kv.depth, env, 'living_hinge depth') : undefined;
    const angle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'living_hinge angle') : undefined;
    const { body: lhBody, faceInfo: lhFaceInfo } = resolvePlanarTargetFaceWithSlice(ctx, target, kv.face, targetId, 'living_hinge');
    const center = resolveEnclosureCutoutCenter2D(lhBody, lhFaceInfo, kv.at, env, 'living_hinge at');
    const face = lhFaceInfo.name;
    const node: ModelNode = {
      kind: 'living-hinge',
      parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
      face,
      center,
      ...(kv.pattern !== undefined ? { pattern } : {}),
      hingeLength,
      hingeWidth,
      slitWidth,
      slitPitch,
      bridgeWidth,
      ...(depth !== undefined ? { depth } : {}),
      ...(angle !== undefined ? { angle } : {}),
    };
    const idx = emitProbeAndPush(ctx, node, 'living_hinge');
    finalizeTargetModifier(localBodies, targetId, outId, target, idx);
    return true;
  }

  if ((m = text.match(/^crush_rib\s+(.+)$/i))) {
    const { targetId, aliasId, rest } = splitTargetAndAsAlias(m[1], 'crush_rib');
    const target = localBodies.get(targetId);
    if (!target || target.consumed) throw new Error(`Unknown body "${targetId}" in crush_rib`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_CRUSH_RIB_KEYS, 'crush_rib');
    const outId = parseOptionalAsId(kv, aliasId, targetId, localBodies);
    const profile = kv.profile ? unquoteStr(kv.profile).toLowerCase() : undefined;
    if (profile !== undefined && profile !== 'pointed' && profile !== 'flat') {
      throw new Error(`Invalid crush_rib profile "${kv.profile}" (expected pointed | flat)`);
    }
    const end = kv.end ? unquoteStr(kv.end) : undefined;
    if (end !== undefined && end !== '+' && end !== '-') {
      throw new Error(`Invalid crush_rib end "${kv.end}" (expected + | -)`);
    }
    const count = kv.count !== undefined ? parseStrictIntInRange(kv.count, env, undefined, 1, 64, 'crush_rib count') : undefined;
    const height = kv.h !== undefined ? parseStrictPositiveLength(kv.h, env, 'crush_rib h') : undefined;
    const width = kv.w !== undefined ? parseStrictPositiveLength(kv.w, env, 'crush_rib w') : undefined;
    const leadIn = kv.lead_in !== undefined ? parseNonNegativeLength(kv.lead_in, env, 0, 'crush_rib lead_in') : undefined;
    const length = kv.len !== undefined ? parseStrictPositiveLength(kv.len, env, 'crush_rib len') : undefined;
    const startOffset = kv.offset !== undefined ? parseNonNegativeLength(kv.offset, env, 0, 'crush_rib offset') : undefined;
    const angle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'crush_rib angle') : undefined;
    const face = resolveCylinderFaceOnTarget(ctx, target, kv.face ?? 'inner', targetId, 'crush_rib', { preferInner: true });
    const node: ModelNode = {
      kind: 'crush-rib',
      parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
      face,
      ...(count !== undefined ? { count } : {}),
      ...(profile !== undefined ? { profile } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(leadIn !== undefined ? { leadIn } : {}),
      ...(length !== undefined ? { length } : {}),
      ...(startOffset !== undefined ? { startOffset } : {}),
      ...(angle !== undefined ? { angle } : {}),
      ...(end !== undefined ? { end } : {}),
    };
    const idx = emitProbeAndPush(ctx, node, 'crush_rib');
    finalizeTargetModifier(localBodies, targetId, outId, target, idx);
    return true;
  }

  if ((m = text.match(/^dogbone\s+(.+)$/i))) {
    const { targetId, aliasId, rest } = splitTargetAndAsAlias(m[1], 'dogbone');
    const target = localBodies.get(targetId);
    if (!target || target.consumed) throw new Error(`Unknown body "${targetId}" in dogbone`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_DOGBONE_KEYS, 'dogbone');
    const outId = parseOptionalAsId(kv, aliasId, targetId, localBodies);
    const bitDiameter = parseStrictPositiveLength(kv.bit_d, env, 'dogbone bit_d');
    const style = kv.style ? unquoteStr(kv.style).toLowerCase() : undefined;
    if (style !== undefined && style !== 'classic-dogbone' && style !== 't-bone' && style !== 'minimal') {
      throw new Error(`Invalid dogbone style "${kv.style}" (expected classic-dogbone | t-bone | minimal)`);
    }
    const flip = parseBoolOpt(kv.flip, undefined, 'dogbone flip');
    let edges: string[] | undefined;
    let faces: string[] | undefined;
    if (kv.faces !== undefined && (kv.edges !== undefined || kv.edge !== undefined)) {
      throw new Error('dogbone: specify either faces= or edges=/edge=, not both');
    }
    if (kv.faces !== undefined) {
      const slice = ctx.evaluateTargetSlice(target.nodeIdx);
      if (!slice.ok) throw new Error(`dogbone failed on "${targetId}": ${slice.errorMessage}`);
      const t = kv.faces.trim();
      const rawItems = t.startsWith('[') && t.endsWith(']') ? splitTopLevelCommas(t.slice(1, -1)) : [t];
      faces = rawItems.map((item) => resolvePlanarSemanticFace(slice.body, item, targetId, 'dogbone').name);
    } else if (kv.edges !== undefined || kv.edge !== undefined) {
      const slice = ctx.evaluateTargetSlice(target.nodeIdx);
      if (!slice.ok) throw new Error(`dogbone failed on "${targetId}": ${slice.errorMessage}`);
      const raw = (kv.edges ?? kv.edge)!.trim();
      const rawItems = raw.startsWith('[') && raw.endsWith(']') ? splitTopLevelCommas(raw.slice(1, -1)) : [raw];
      edges = resolveDogboneEdges(slice.body, rawItems, targetId);
    }
    const node: ModelNode = {
      kind: 'dogbone',
      parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
      ...(edges ? { edges } : {}),
      ...(faces ? { faces } : {}),
      bitDiameter,
      ...(style !== undefined ? { style } : {}),
      ...(flip !== undefined ? { flip } : {}),
    };
    const idx = emitProbeAndPush(ctx, node, 'dogbone');
    finalizeTargetModifier(localBodies, targetId, outId, target, idx);
    return true;
  }

  if ((m = text.match(/^finger_joint\s+([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    const [, aId, bId, rawRest] = m;
    const { rest, aliasId } = splitPairAndAsAlias(aId, bId, rawRest, 'finger_joint');
    const plateA = localBodies.get(aId);
    const plateB = localBodies.get(bId);
    if (!plateA || plateA.consumed) throw new Error(`Unknown body "${aId}" in finger_joint`);
    if (!plateB || plateB.consumed) throw new Error(`Unknown body "${bId}" in finger_joint`);
    const kv = parseKvArgs(rest);
    assertCommandSpecKeys(kv, 'finger_joint');
    const outId = parseOptionalAsId(kv, aliasId, aId, localBodies);
    const fingerCount = kv.count !== undefined ? parseStrictIntInRange(kv.count, env, undefined, 2, 100, 'finger_joint count') : undefined;
    const fingerWidth = kv.w !== undefined ? parseStrictPositiveLength(kv.w, env, 'finger_joint w') : undefined;
    const clearance = kv.clearance !== undefined ? parseNonNegativeLength(kv.clearance, env, 0, 'finger_joint clearance') : undefined;
    const startWithTab = parseBoolOpt(kv.start_tab, undefined, 'finger_joint start_tab');
    const node: ModelNode = {
      kind: 'finger-joint',
      plateA: { node: plateA.nodeIdx, side: plateA.side ?? 'solid' },
      plateB: { node: plateB.nodeIdx, side: plateB.side ?? 'solid' },
      ...(fingerCount !== undefined ? { fingerCount } : {}),
      ...(fingerWidth !== undefined ? { fingerWidth } : {}),
      ...(clearance !== undefined ? { clearance } : {}),
      ...(startWithTab !== undefined ? { startWithTab } : {}),
    };
    const idx = emitProbeAndPush(ctx, node, 'finger_joint');
    plateB.consumed = true;
    if (outId === aId) {
      localBodies.set(aId, { ...plateA, nodeIdx: idx, side: 'solid', partCount: 2, loftMeta: undefined });
    } else {
      plateA.consumed = true;
      localBodies.set(outId, { ...plateA, nodeIdx: idx, rootIdx: idx, side: 'solid', partCount: 2, consumed: false, loftMeta: undefined });
    }
    return true;
  }

  if ((m = text.match(/^tab_and_slot\s+([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i))) {
    const [, aId, bId, rawRest] = m;
    const { rest, aliasId } = splitPairAndAsAlias(aId, bId, rawRest, 'tab_and_slot');
    const plateA = localBodies.get(aId);
    const plateB = localBodies.get(bId);
    if (!plateA || plateA.consumed) throw new Error(`Unknown body "${aId}" in tab_and_slot`);
    if (!plateB || plateB.consumed) throw new Error(`Unknown body "${bId}" in tab_and_slot`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_TAB_AND_SLOT_KEYS, 'tab_and_slot');
    const outId = parseOptionalAsId(kv, aliasId, aId, localBodies);
    const length = parseStrictPositiveLength(kv.len, env, 'tab_and_slot len');
    const height = parseStrictPositiveLength(kv.h, env, 'tab_and_slot h');
    const count = kv.count !== undefined ? parseStrictIntInRange(kv.count, env, undefined, 1, 64, 'tab_and_slot count') : undefined;
    const pitch = kv.pitch !== undefined ? parseStrictPositiveLength(kv.pitch, env, 'tab_and_slot pitch') : undefined;
    const edgeOffset = kv.offset !== undefined ? parseNonNegativeLength(kv.offset, env, 0, 'tab_and_slot offset') : undefined;
    const clearance = kv.clearance !== undefined ? parseNonNegativeLength(kv.clearance, env, 0, 'tab_and_slot clearance') : undefined;
    const through = parseBoolOpt(kv.through, undefined, 'tab_and_slot through');
    const slotDepth = kv.depth !== undefined ? parseStrictPositiveLength(kv.depth, env, 'tab_and_slot depth') : undefined;
    const sliceA = ctx.evaluateTargetSlice(plateA.nodeIdx, plateA.side);
    if (!sliceA.ok) throw new Error(`tab_and_slot failed inspecting plateA "${aId}": ${sliceA.errorMessage}`);
    const sliceB = ctx.evaluateTargetSlice(plateB.nodeIdx, plateB.side);
    if (!sliceB.ok) throw new Error(`tab_and_slot failed inspecting plateB "${bId}": ${sliceB.errorMessage}`);
    const pickLongEdgeOnDir = (dirVec: readonly [number, number, number], targetCenter?: readonly [number, number, number]): string | undefined => {
      let bestWallIdx = -1;
      let bestWallProj = -Infinity;
      for (let fi = 0; fi < sliceA.body.mesh.faces.length; fi++) {
        const f = sliceA.body.mesh.faces[fi];
        if (f.kind !== 'plane' || !f.normal || !f.centroid) continue;
        if (dot3(f.normal, dirVec) <= 0.85) continue;
        const proj = dot3(f.centroid, dirVec);
        if (proj > bestWallProj) { bestWallProj = proj; bestWallIdx = fi; }
      }
      if (bestWallIdx < 0) return undefined;
      let bestName: string | undefined;
      let bestScore = -Infinity;
      for (const e of sliceA.body.mesh.edges) {
        if (!e.straight || !e.names?.length || !e.faces.includes(bestWallIdx)) continue;
        const eLen = Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1], e.b[2] - e.a[2]);
        if (eLen < 1e-4) continue;
        const fitBonus = eLen >= length - 1e-4 ? 1e5 : 0;
        const mid: [number, number, number] = [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2, (e.a[2] + e.b[2]) / 2];
        const proxBonus = targetCenter ? -Math.hypot(mid[0] - targetCenter[0], mid[1] - targetCenter[1], mid[2] - targetCenter[2]) * 0.01 : 0;
        const score = fitBonus + eLen * 10 + proxBonus;
        if (score > bestScore) { bestScore = score; bestName = e.names[0]; }
      }
      return bestName;
    };
    const inferBestMatingPair = (): { edge: string; face: string } | undefined => {
      let best: { edge: string; face: string } | undefined;
      let bestDist = Infinity;
      for (const fb of sliceB.body.mesh.faces) {
        if (fb.kind !== 'plane' || !fb.name || !fb.normal || !fb.centroid) continue;
        const oppDir: readonly [number, number, number] = [-fb.normal[0], -fb.normal[1], -fb.normal[2]];
        const candEdge = pickLongEdgeOnDir(oppDir, fb.centroid);
        if (!candEdge) continue;
        const eObj = sliceA.body.mesh.edges.find((e) => e.names?.includes(candEdge));
        if (!eObj) continue;
        const mid: [number, number, number] = [(eObj.a[0] + eObj.b[0]) / 2, (eObj.a[1] + eObj.b[1]) / 2, (eObj.a[2] + eObj.b[2]) / 2];
        const planeDist = Math.abs(dot3([mid[0] - fb.centroid[0], mid[1] - fb.centroid[1], mid[2] - fb.centroid[2]], fb.normal));
        if (planeDist < bestDist) { bestDist = planeDist; best = { edge: candEdge, face: fb.name }; }
      }
      return best;
    };
    let resolvedFace = kv.face ? resolvePlanarSemanticFace(sliceB.body, kv.face, bId, 'tab_and_slot') : undefined;
    let edge: string | undefined;
    if (kv.edge) {
      const rawEdge = unquoteStr(kv.edge);
      const lowerEdge = rawEdge.toLowerCase();
      const reqNorm = rawEdge.replace(/\bn\d+(?=(?:_p\d+)?\.)/g, 'n*');
      const reqBase = reqNorm.replace(/#\d+$/, '');
      const exactEdge = sliceA.body.mesh.edges.find((e) => e.names?.includes(rawEdge));
      const matchedEdges = exactEdge
        ? [rawEdge]
        : sliceA.body.mesh.edges.flatMap((e) => (e.names ?? []).filter((nm) => {
            const nrm = nm.replace(/\bn\d+(?=(?:_p\d+)?\.)/g, 'n*');
            return nrm === reqNorm || nrm.replace(/#\d+$/, '') === reqBase;
          }));
      const uniqueEdgeBases = new Set(matchedEdges.map((nm) => nm.replace(/#\d+$/, '')));
      if (uniqueEdgeBases.size === 1) {
        edge = matchedEdges[0];
      } else if (SHEET_DIR_VECTORS[lowerEdge]) {
        edge = pickLongEdgeOnDir(SHEET_DIR_VECTORS[lowerEdge], resolvedFace?.centroid);
        if (!edge) throw new Error(`tab_and_slot could not find a "${lowerEdge}" edge on "${aId}"`);
      } else {
        edge = rawEdge;
      }
    }
    if (!resolvedFace || !edge) {
      const inferred = inferBestMatingPair();
      const rf = resolvedFace;
      if (!edge) {
        if (rf?.normal) edge = pickLongEdgeOnDir([-rf.normal[0], -rf.normal[1], -rf.normal[2]], rf.centroid);
        edge = edge ?? inferred?.edge;
      }
      if (!rf && inferred) {
        const fb = sliceB.body.mesh.faces.find((f) => f.name === inferred.face);
        if (fb?.name && fb.normal && fb.centroid) resolvedFace = { name: fb.name, normal: fb.normal, centroid: fb.centroid };
      }
    }
    if (!edge) throw new Error('tab_and_slot requires edge=front|back|left|right|top|bottom|<edgeName>');
    if (!resolvedFace) throw new Error('tab_and_slot requires face=front|back|left|right|top|bottom|<faceName>');
    const face = resolvedFace.name;
    const node: ModelNode = {
      kind: 'tab-and-slot',
      plateA: { node: plateA.nodeIdx, side: plateA.side ?? 'solid' },
      edges: [edge],
      plateB: { node: plateB.nodeIdx, side: plateB.side ?? 'solid' },
      faces: [face],
      length,
      height,
      ...(count !== undefined ? { count } : {}),
      ...(pitch !== undefined ? { pitch } : {}),
      ...(edgeOffset !== undefined ? { edgeOffset } : {}),
      ...(clearance !== undefined ? { clearance } : {}),
      ...(through !== undefined ? { through } : {}),
      ...(slotDepth !== undefined ? { slotDepth } : {}),
    };
    const idx = emitProbeAndPush(ctx, node, 'tab_and_slot');
    plateB.consumed = true;
    if (outId === aId) {
      localBodies.set(aId, { ...plateA, nodeIdx: idx, side: 'solid', partCount: 2, loftMeta: undefined });
    } else {
      plateA.consumed = true;
      localBodies.set(outId, { ...plateA, nodeIdx: idx, rootIdx: idx, side: 'solid', partCount: 2, consumed: false, loftMeta: undefined });
    }
    return true;
  }

  return false;
}
