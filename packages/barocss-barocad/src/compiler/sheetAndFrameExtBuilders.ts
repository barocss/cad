import { bodyKey, type ModelNode } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  assertUniqueId,
  finalizeTargetModifier,
  parseCenter2D,
  parseNonNegativeLength,
  parseOptionalAsId,
  parseStrictIntInRange,
  parseStrictPositiveLength,
  resolveDirOpt,
  resolvePlanarSemanticFace,
  splitTargetAndAsAlias,
  unquoteStr,
} from './enclosureJoineryBuilders.js';
import {
  assertAllowedKvKeys,
  evalAngleExpr,
  evalLengthExpr,
  evalScalarExpr,
  parseAngleVec3,
  parseIdent,
  parseKvArgs,
  parseStrictBool,
  parseVec3,
  splitTopLevelCommas,
} from './parseHelpers.js';
import { pickSemanticSheetEdge } from './sheetEdgeFrame.js';
import { resolveFrameAttachmentFaceName } from './semanticRefHelpers.js';
import { buildSheetPathFlangeNode, resolveSheetSkinSemanticFace } from './sheetFormingHelpers.js';
import type { BodyRecord, GeometryScopeSpec, SketchRecord, SliceBody, SliceEvaluatorContext } from './types.js';

function splitTopLevelBrackets(raw: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '[' || ch === '(') depth++;
    else if (ch === ']' || ch === ')') depth--;
    else if (ch === ',' && depth === 0) {
      const part = raw.slice(start, i).trim();
      if (part) out.push(part);
      start = i + 1;
    }
  }
  const tail = raw.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

function parse2DPathPoints(raw: string, env: Readonly<Record<string, number>>, label: string): [number, number][] {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error(`Invalid ${label} path "${raw}" (expected [[x1,y1], ...])`);
  }
  const items = splitTopLevelBrackets(trimmed.slice(1, -1));
  if (items.length < 2) throw new Error(`${label} path requires at least 2 points`);
  return items.map((item, idx) => {
    if (!item.startsWith('[') || !item.endsWith(']')) {
      throw new Error(`Invalid ${label} path[${idx}] "${item}"`);
    }
    const parts = splitTopLevelCommas(item.slice(1, -1));
    if (parts.length !== 2) throw new Error(`${label} path[${idx}] must have 2 coordinates [x, y]`);
    const x = evalLengthExpr(parts[0].trim(), env, `${label} path[${idx}][0]`);
    const y = evalLengthExpr(parts[1].trim(), env, `${label} path[${idx}][1]`);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error(`${label} path[${idx}] must be finite`);
    }
    return [x, y];
  });
}

function parsePointList3D(raw: string | undefined, env: Readonly<Record<string, number>>, label: string): [number, number, number][] {
  if (!raw) throw new Error(`${label} requires path=[[x1,y1,z1], [x2,y2,z2], ...]`);
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error(`Invalid ${label} path "${raw}"`);
  }
  const items = splitTopLevelBrackets(trimmed.slice(1, -1));
  if (items.length < 2) throw new Error(`${label} path requires at least 2 points`);
  return items.map((item, idx) => parseVec3(item, env, [0, 0, 0], 'length', `${label} path[${idx}]`));
}

function parseSegmentList(raw: string | undefined, numPts: number, closed: boolean, label: string): [number, number][] {
  if (!raw) {
    const segs: [number, number][] = [];
    for (let i = 0; i < numPts - 1; i++) segs.push([i, i + 1]);
    if (closed && numPts >= 3) segs.push([numPts - 1, 0]);
    return segs;
  }
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error(`Invalid ${label} segments "${raw}"`);
  }
  const items = splitTopLevelBrackets(trimmed.slice(1, -1));
  if (items.length === 0) throw new Error(`${label} segments cannot be empty`);
  const seen = new Set<string>();
  return items.map((item, idx) => {
    if (!item.startsWith('[') || !item.endsWith(']')) {
      throw new Error(`Invalid ${label} segments[${idx}] "${item}"`);
    }
    const pair = splitTopLevelCommas(item.slice(1, -1));
    if (pair.length !== 2) throw new Error(`${label} segments[${idx}] must have 2 indices`);
    const rawA = pair[0].trim();
    const rawB = pair[1].trim();
    if (!rawA || !rawB) {
      throw new Error(`Invalid ${label} segment [${pair[0]}, ${pair[1]}] for ${numPts} points`);
    }
    const a = Number(rawA);
    const b = Number(rawB);
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || a >= numPts || b < 0 || b >= numPts || a === b) {
      throw new Error(`Invalid ${label} segment [${pair[0]}, ${pair[1]}] for ${numPts} points`);
    }
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (seen.has(key)) throw new Error(`Duplicate ${label} segment [${a}, ${b}]`);
    seen.add(key);
    return [a, b];
  });
}

function parseKFactorOpt(raw: string | undefined, env: Readonly<Record<string, number>>, construct: string): number {
  if (raw === undefined) return 0.5;
  const k = evalScalarExpr(raw, env, `${construct} k`);
  if (!Number.isFinite(k) || k <= 0 || k >= 1) {
    throw new Error(`${construct} k must be strictly inside (0, 1), got ${raw}`);
  }
  return k;
}

function resolveSheetEdgeOrSemantic(body: SliceBody, rawEdge: string, targetId: string, construct: string): string {
  const cleaned = unquoteStr(rawEdge);
  const lower = cleaned.toLowerCase();
  if (lower === 'front' || lower === 'back' || lower === 'left' || lower === 'right' || lower === 'top') {
    const picked = pickSemanticSheetEdge(body, body.mesh.edges, lower);
    if (picked?.names?.[0]) return picked.names[0];
    throw new Error(`${construct} could not resolve semantic edge "${lower}" on "${targetId}"`);
  }
  const exact = body.mesh.edges.find((e) => e.names?.includes(cleaned));
  if (exact) return cleaned;
  const reqNorm = cleaned.replace(/\bn\d+(?=(?:_p\d+)?\.)/g, 'n*');
  const reqBase = reqNorm.replace(/#\d+$/, '');
  const matchedNames: string[] = [];
  for (const e of body.mesh.edges) {
    for (const nm of e.names ?? []) {
      const nrm = nm.replace(/\bn\d+(?=(?:_p\d+)?\.)/g, 'n*');
      if (nrm === reqNorm || nrm.replace(/#\d+$/, '') === reqBase) matchedNames.push(nm);
    }
  }
  const uniqueBases = new Set(matchedNames.map((nm) => nm.replace(/#\d+$/, '')));
  if (uniqueBases.size === 1) return matchedNames[0];
  throw new Error(`${construct} could not find edge "${cleaned}" on "${targetId}"`);
}

function resolveFrameMemberBody(
  ctx: SliceEvaluatorContext,
  target: BodyRecord,
  targetId: string,
  memberRaw: string | undefined,
  env: Readonly<Record<string, number>>,
  construct: string,
): { side: 'solid' | `part${number}`; body: SliceBody } {
  const rootNode = ctx.nodes[target.rootIdx];
  const isMultiFrame = rootNode?.kind === 'frame' && rootNode.segments.length > 1;
  let side: 'solid' | `part${number}` = (target.side ?? 'solid') as 'solid' | `part${number}`;
  if (memberRaw !== undefined) {
    if (!rootNode || rootNode.kind !== 'frame') {
      throw new Error(`${construct} member= requires a frame target (got "${targetId}")`);
    }
    const member = parseStrictIntInRange(memberRaw, env, undefined, 0, rootNode.segments.length - 1, `${construct} member`);
    side = isMultiFrame ? `part${member}` : 'solid';
  }
  if (side === 'solid') {
    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) throw new Error(`${construct} failed on "${targetId}": ${slice.errorMessage}`);
    return { side, body: slice.body };
  }
  const { subDoc, targetIdx } = ctx.buildNodeSliceDoc([target.nodeIdx]);
  const probe = evaluateDoc(subDoc, 1);
  if (!probe.ok) throw new Error(`${construct} cannot inspect frame "${targetId}"`);
  const wantKey = bodyKey({ node: targetIdx, side }, subDoc.nodes);
  const memberBody = probe.bodies.find((b) => b.key === wantKey);
  if (!memberBody) throw new Error(`${construct} could not find member "${side}" on "${targetId}"`);
  return { side, body: memberBody };
}

function resolveBendFace(body: SliceBody, rawFace: string, targetId: string, construct: string): string {
  const cleaned = unquoteStr(rawFace);
  const lower = cleaned.toLowerCase();
  const exact = body.mesh.faces.find((f) => f.name === cleaned);
  if (exact?.name) return exact.name;
  const bends = body.mesh.faces.filter((f) => f.name && /\.bend\.(inner|outer)/i.test(f.name));
  if (lower === 'bend' || lower === 'inner' || lower === 'outer') {
    if (bends.length === 0) throw new Error(`${construct} found no bend face on "${targetId}"`);
    if (lower === 'inner') {
      const inner = bends.find((f) => /\.bend\.inner/i.test(f.name!));
      if (inner?.name) return inner.name;
    } else if (lower === 'outer') {
      const outer = bends.find((f) => /\.bend\.outer/i.test(f.name!));
      if (outer?.name) return outer.name;
    }
    return bends[0].name!;
  }
  const reqNorm = cleaned.replace(/\bn\d+(?=(?:_p\d+)?\.)/g, 'n*');
  const reqBase = reqNorm.replace(/#\d+$/, '');
  const matches = body.mesh.faces.filter((f) => {
    if (!f.name) return false;
    const nrm = f.name.replace(/\bn\d+(?=(?:_p\d+)?\.)/g, 'n*');
    return nrm === reqNorm || nrm.replace(/#\d+$/, '') === reqBase;
  });
  const uniqueBases = new Set(matches.map((f) => f.name!.replace(/#\d+$/, '')));
  if (uniqueBases.size === 1) return matches[0].name!;
  throw new Error(`${construct} could not find bend face "${cleaned}" on "${targetId}"`);
}

function parseFrameAttachmentHeader(
  rawHeader: string,
  construct: string,
): { id: string; targetId: string; rest: string } {
  const m = rawHeader.match(/^([A-Za-z_][A-Za-z0-9_]*)\s+on\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (!m) throw new Error(`${construct} requires syntax: ${construct} <id> on <targetId> ...`);
  return { id: m[1], targetId: m[2], rest: m[3].trim() };
}

function emitProbeAndPush(ctx: SliceEvaluatorContext, node: ModelNode, construct: string): number {
  const probe = ctx.tryExtraNodeSlice(node);
  if (!probe.ok) throw new Error(`${construct} failed: ${probe.errorMessage}`);
  return ctx.pushNode(node);
}

const VALID_TSLOT_KEYS = new Set(['path', 'segments', 'size', 'cells', 'open_slots', 'opening', 'lip', 'undercut', 'depth', 'bore', 'corner', 'closed', 'at', 'rot', 'color', 'material']);
const VALID_SHEET_JOG_KEYS = new Set(['edge', 'offset', 'len', 'length', 'angle', 'r', 'bend_r', 'dir', 'as']);
const VALID_SHEET_DIMPLE_KEYS = new Set(['shape', 'size', 'len', 'depth', 'draft', 'hole_d', 'angle', 'dir', 'at', 'face', 'as']);
const VALID_SHEET_BEAD_KEYS = new Set(['from', 'path', 'closed', 'w', 'depth', 'draft', 'fillet_r', 'end', 'dir', 'face', 'as']);
const VALID_SHEET_GUSSET_KEYS = new Set(['w', 'leg1', 'leg2', 'profile', 'stamped', 'count', 'spacing', 'offset', 'face', 'as']);
const VALID_SHEET_EXTRUDED_HOLE_KEYS = new Set(['d', 'h', 'wall', 'flare', 'count', 'spacing', 'angle', 'dir', 'at', 'face', 'as']);
const VALID_SHEET_KNOCKOUT_KEYS = new Set(['d', 'od', 'kerf', 'tabs', 'tab_w', 'angle', 'depth', 'at', 'face', 'as']);
const VALID_SHEET_LANCE_TAB_KEYS = new Set(['len', 'w', 'bend_angle', 'hole_d', 'angle', 'dir', 'at', 'face', 'as']);
const VALID_SHEET_BRIDGE_LANCE_KEYS = new Set(['len', 'w', 'h', 'leg_angle', 'count', 'spacing', 'angle', 'dir', 'at', 'face', 'as']);
const VALID_SHEET_PERFORATE_KEYS = new Set(['pattern', 'hole', 'slot_len', 'pitch', 'pitch_y', 'margin', 'bend_margin', 'angle', 'boundary', 'face', 'as']);
const VALID_SHEET_LOFTED_KEYS = new Set(['t', 'thickness', 'r', 'bend_r', 'k', 'forming', 'facets', 'side', 'seam_gap', 'at', 'rot', 'color', 'material']);
const VALID_SHEET_PATH_FLANGE_KEYS = new Set(['from', 'path', 'closed', 'side', 'dir', 'width', 'len', 'length', 'angle', 't', 'thickness', 'r', 'bend_r', 'k', 'corner_r', 'measure', 'position', 'at', 'rot', 'color', 'material']);
const VALID_FRAME_CLAMP_KEYS = new Set(['member', 'face', 'center', 'at', 'style', 'tube_d', 'band_w', 't', 'ear_len', 'bolt_d', 'standoff', 'angle', 'join', 'color', 'material']);
const VALID_FRAME_LUG_KEYS = new Set(['member', 'face', 'center', 'at', 'style', 'w', 'h', 't', 'hole_d', 'clevis_gap', 'angle', 'join', 'color', 'material']);
const VALID_FRAME_SPLICE_KEYS = new Set(['member', 'face', 'center', 'at', 'len', 'w', 't', 'chamfer', 'bolt_d', 'bolts_per_side', 'rows', 'seam_span', 'pitch', 'row_gauge', 'angle', 'join', 'color', 'material']);

/**
 * Compiles Wave 7C sheet-metal forming/flange and frame attachment DSL statements into native `@barocss/cad-model` nodes.
 */
export function tryEmitSheetAndFrameExtStatement(
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  sketches: ReadonlyMap<string, SketchRecord>,
): boolean {
  let m: RegExpMatchArray | null;

  if ((m = text.match(/^tslot\s+([A-Za-z_][A-Za-z0-9_]*)\s+(.+)$/i))) {
    const id = m[1];
    assertUniqueId(id, localBodies, 'tslot');
    const kv = parseKvArgs(m[2]);
    assertAllowedKvKeys(kv, VALID_TSLOT_KEYS, 'tslot');
    const points = parsePointList3D(kv.path, env, 'tslot');
    const closed = kv.closed !== undefined ? parseStrictBool(kv.closed, 'tslot closed', false) : false;
    const rawSegs = parseSegmentList(kv.segments, points.length, closed, 'tslot');
    const size = parseStrictPositiveLength(kv.size, env, 'tslot size');
    const cells = parseStrictIntInRange(kv.cells, env, 1, 1, 2, 'tslot cells') as 1 | 2;
    if (cells === 2 && kv.open_slots !== undefined) {
      throw new Error('tslot open_slots is only valid when cells=1 (2-cell profiles always open all 6 slots)');
    }
    const openSlots = cells === 1 ? parseStrictIntInRange(kv.open_slots, env, 4, 0, 4, 'tslot open_slots') : 6;
    const opening = kv.opening !== undefined ? parseStrictPositiveLength(kv.opening, env, 'tslot opening') : size * 0.28;
    const lip = kv.lip !== undefined ? parseStrictPositiveLength(kv.lip, env, 'tslot lip') : size * 0.08;
    const undercut = kv.undercut !== undefined ? parseStrictPositiveLength(kv.undercut, env, 'tslot undercut') : size * 0.50;
    const depth = kv.depth !== undefined ? parseStrictPositiveLength(kv.depth, env, 'tslot depth') : size * 0.28;
    const bore = kv.bore !== undefined ? parseStrictPositiveLength(kv.bore, env, 'tslot bore') : size * 0.25;
    const cornerRaw = kv.corner ? unquoteStr(kv.corner).toLowerCase() : 'miter';
    const cornerMap: Record<string, 'mitre' | 'butt' | 'cope'> = { miter: 'mitre', mitre: 'mitre', butt: 'butt', cope: 'cope' };
    const corner = cornerMap[cornerRaw];
    if (!corner) throw new Error(`Invalid tslot corner "${kv.corner}" (expected miter | butt | cope)`);
    const frameNode: ModelNode = {
      kind: 'frame',
      points,
      segments: rawSegs.map(([a, b]) => [a, b]),
      section: { kind: 'tslot', size, cells, ...(cells === 1 ? { openSlots } : {}), opening, lip, undercut, depth, bore },
      corners: { default: corner },
    };
    const rootIdx = emitProbeAndPush(ctx, frameNode, 'tslot');
    const finalIdx = ctx.applyTransforms(
      rootIdx,
      parseAngleVec3(kv.rot, env, [0, 0, 0], 'tslot rot'),
      parseVec3(kv.at, env, [0, 0, 0], 'length', 'tslot at'),
    );
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, {
      nodeIdx: finalIdx,
      rootIdx,
      color: look.color,
      material: look.material,
      ...(rawSegs.length > 1 ? { partCount: rawSegs.length } : {}),
    });
    return true;
  }

  if ((m = text.match(/^sheet_jog\s+(.+)$/i))) {
    const { targetId, aliasId, rest } = splitTargetAndAsAlias(m[1], 'sheet_jog');
    const target = localBodies.get(targetId);
    if (!target || target.consumed) throw new Error(`Unknown body "${targetId}" in sheet_jog`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SHEET_JOG_KEYS, 'sheet_jog');
    const outId = parseOptionalAsId(kv, aliasId, targetId, localBodies);
    if (!kv.edge) throw new Error('sheet_jog requires edge=<front|back|left|right|name>');
    const offset = kv.offset !== undefined ? parseStrictPositiveLength(kv.offset, env, 'sheet_jog offset') : undefined;
    const lenRaw = kv.len ?? kv.length;
    const length = lenRaw !== undefined ? parseStrictPositiveLength(lenRaw, env, 'sheet_jog len') : undefined;
    const angle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'sheet_jog angle') : undefined;
    const rRaw = kv.r ?? kv.bend_r;
    const bendRadius = rRaw !== undefined ? parseStrictPositiveLength(rRaw, env, 'sheet_jog r') : undefined;
    const dir = resolveDirOpt(kv.dir, 'sheet_jog');
    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) throw new Error(`sheet_jog failed on "${targetId}": ${slice.errorMessage}`);
    const edge = resolveSheetEdgeOrSemantic(slice.body, kv.edge, targetId, 'sheet_jog');
    const node: ModelNode = {
      kind: 'sheet-jog',
      parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
      edges: [edge],
      ...(offset !== undefined ? { offset } : {}),
      ...(length !== undefined ? { length } : {}),
      ...(angle !== undefined ? { angle } : {}),
      ...(bendRadius !== undefined ? { bendRadius } : {}),
      ...(dir === 'down' ? { flip: true } : {}),
    };
    const idx = emitProbeAndPush(ctx, node, 'sheet_jog');
    finalizeTargetModifier(localBodies, targetId, outId, target, idx);
    return true;
  }

  if ((m = text.match(/^sheet_dimple\s+(.+)$/i))) {
    const { targetId, aliasId, rest } = splitTargetAndAsAlias(m[1], 'sheet_dimple');
    const target = localBodies.get(targetId);
    if (!target || target.consumed) throw new Error(`Unknown body "${targetId}" in sheet_dimple`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SHEET_DIMPLE_KEYS, 'sheet_dimple');
    const outId = parseOptionalAsId(kv, aliasId, targetId, localBodies);
    const shape = kv.shape ? unquoteStr(kv.shape).toLowerCase() : undefined;
    if (shape !== undefined && shape !== 'round' && shape !== 'rectangle' && shape !== 'hex') {
      throw new Error(`Invalid sheet_dimple shape "${kv.shape}" (expected round | rectangle | hex)`);
    }
    const size = parseStrictPositiveLength(kv.size, env, 'sheet_dimple size');
    const depth = parseStrictPositiveLength(kv.depth, env, 'sheet_dimple depth');
    const length = kv.len !== undefined ? parseStrictPositiveLength(kv.len, env, 'sheet_dimple len') : undefined;
    const draftAngle = kv.draft !== undefined ? evalAngleExpr(kv.draft, env, 'sheet_dimple draft') : undefined;
    const holeDiameter = kv.hole_d !== undefined ? parseNonNegativeLength(kv.hole_d, env, 0, 'sheet_dimple hole_d') : undefined;
    const angle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'sheet_dimple angle') : undefined;
    const direction = resolveDirOpt(kv.dir, 'sheet_dimple');
    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) throw new Error(`sheet_dimple failed on "${targetId}": ${slice.errorMessage}`);
    const resolvedFace = resolveSheetSkinSemanticFace(slice.body, kv.face ?? 'top', targetId, 'sheet_dimple');
    const face = resolvedFace.name;
    const center = parseCenter2D(kv.at, env, resolvedFace.centerUV, 'sheet_dimple at');
    const node: ModelNode = {
      kind: 'sheet-dimple',
      parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
      face,
      center,
      ...(shape !== undefined ? { shape } : {}),
      size,
      ...(length !== undefined ? { length } : {}),
      depth,
      ...(draftAngle !== undefined ? { draftAngle } : {}),
      ...(holeDiameter !== undefined ? { holeDiameter } : {}),
      ...(angle !== undefined ? { angle } : {}),
      ...(direction !== undefined ? { direction } : {}),
    };
    const idx = emitProbeAndPush(ctx, node, 'sheet_dimple');
    finalizeTargetModifier(localBodies, targetId, outId, target, idx);
    return true;
  }

  if ((m = text.match(/^sheet_bead\s+(.+)$/i))) {
    const { targetId, aliasId, rest } = splitTargetAndAsAlias(m[1], 'sheet_bead');
    const target = localBodies.get(targetId);
    if (!target || target.consumed) throw new Error(`Unknown body "${targetId}" in sheet_bead`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SHEET_BEAD_KEYS, 'sheet_bead');
    const outId = parseOptionalAsId(kv, aliasId, targetId, localBodies);
    if ((kv.from !== undefined) === (kv.path !== undefined)) {
      throw new Error('sheet_bead requires exactly one of from=<sketchId> or path=[[x1,y1],...]');
    }
    const width = parseStrictPositiveLength(kv.w, env, 'sheet_bead w');
    const depth = parseStrictPositiveLength(kv.depth, env, 'sheet_bead depth');
    const closed = kv.closed !== undefined ? parseStrictBool(kv.closed, 'sheet_bead closed', false) : undefined;
    const draftAngle = kv.draft !== undefined ? evalAngleExpr(kv.draft, env, 'sheet_bead draft') : undefined;
    const filletRadius = kv.fillet_r !== undefined ? parseNonNegativeLength(kv.fillet_r, env, 0, 'sheet_bead fillet_r') : undefined;
    const endCondition = kv.end ? unquoteStr(kv.end).toLowerCase() : undefined;
    if (endCondition !== undefined && endCondition !== 'rounded' && endCondition !== 'lance' && endCondition !== 'flat') {
      throw new Error(`Invalid sheet_bead end "${kv.end}" (expected rounded | lance | flat)`);
    }
    const direction = resolveDirOpt(kv.dir, 'sheet_bead');
    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) throw new Error(`sheet_bead failed on "${targetId}": ${slice.errorMessage}`);
    const resolvedFace = resolveSheetSkinSemanticFace(slice.body, kv.face ?? 'top', targetId, 'sheet_bead');
    const face = resolvedFace.name;
    let sketchIdx: number | undefined;
    let path: [number, number][] | undefined;
    if (kv.from !== undefined) {
      const skId = parseIdent(kv.from);
      const skRec = skId ? sketches.get(skId) : undefined;
      if (!skRec) throw new Error(`Unknown sketch "${kv.from}" in sheet_bead`);
      sketchIdx = ctx.pushNode(skRec.profileNode);
    } else {
      path = parse2DPathPoints(kv.path!, env, 'sheet_bead');
    }
    const makeBeadNode = (beadPath?: [number, number][]): ModelNode => ({
      kind: 'sheet-bead',
      parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
      face,
      ...(sketchIdx !== undefined ? { sketch: sketchIdx } : {}),
      ...(beadPath ? { path: beadPath } : {}),
      ...(closed !== undefined ? { closed } : {}),
      width,
      depth,
      ...(draftAngle !== undefined ? { draftAngle } : {}),
      ...(filletRadius !== undefined ? { filletRadius } : {}),
      ...(endCondition !== undefined ? { endCondition } : {}),
      ...(direction !== undefined ? { direction } : {}),
    });
    let node = makeBeadNode(path);
    const probe = ctx.tryExtraNodeSlice(node);
    if (!probe.ok) {
      // Retry once ONLY on true origin-centered faces (`originUV == -centerUV`) or horizontal `xy` sheets
      // whose face contains `(0,0)` (`originUV < 0`), when every raw path point fits `[-centerUV, +centerUV]`.
      const isOriginCentered = Math.hypot(resolvedFace.originUV[0] + resolvedFace.centerUV[0], resolvedFace.originUV[1] + resolvedFace.centerUV[1]) <= 1e-3;
      const isHorizontalContainingOrigin =
        resolvedFace.originUV[0] < -1e-3 &&
        resolvedFace.originUV[1] < -1e-3 &&
        resolvedFace.normal !== undefined &&
        Math.abs(resolvedFace.normal[2]) > 1 - 1e-6;
      const rawInCenteredBounds =
        path !== undefined &&
        path.every(([u, v]) => Math.abs(u) <= resolvedFace.centerUV[0] && Math.abs(v) <= resolvedFace.centerUV[1]);
      if (path && /\[BEAD_OUT_OF_FACE\]/.test(probe.errorMessage) && rawInCenteredBounds && (isOriginCentered || isHorizontalContainingOrigin)) {
        const shift: [number, number] = isOriginCentered
          ? resolvedFace.centerUV
          : [-resolvedFace.originUV[0], -resolvedFace.originUV[1]];
        const shiftedNode = makeBeadNode(path.map(([u, v]): [number, number] => [u + shift[0], v + shift[1]]));
        if (ctx.tryExtraNodeSlice(shiftedNode).ok) node = shiftedNode;
        else throw new Error(`sheet_bead failed: ${probe.errorMessage}`);
      } else {
        throw new Error(`sheet_bead failed: ${probe.errorMessage}`);
      }
    }
    const idx = ctx.pushNode(node);
    finalizeTargetModifier(localBodies, targetId, outId, target, idx);
    return true;
  }

  if ((m = text.match(/^sheet_gusset\s+(.+)$/i))) {
    const { targetId, aliasId, rest } = splitTargetAndAsAlias(m[1], 'sheet_gusset');
    const target = localBodies.get(targetId);
    if (!target || target.consumed) throw new Error(`Unknown body "${targetId}" in sheet_gusset`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SHEET_GUSSET_KEYS, 'sheet_gusset');
    const outId = parseOptionalAsId(kv, aliasId, targetId, localBodies);
    const width = parseStrictPositiveLength(kv.w, env, 'sheet_gusset w');
    const leg1 = parseStrictPositiveLength(kv.leg1, env, 'sheet_gusset leg1');
    const leg2 = kv.leg2 !== undefined ? parseStrictPositiveLength(kv.leg2, env, 'sheet_gusset leg2') : undefined;
    const profile = kv.profile ? unquoteStr(kv.profile).toLowerCase() : undefined;
    if (profile !== undefined && profile !== 'triangular' && profile !== 'flat') {
      throw new Error(`Invalid sheet_gusset profile "${kv.profile}" (expected triangular | flat)`);
    }
    const stamped = kv.stamped !== undefined ? parseStrictBool(kv.stamped, 'sheet_gusset stamped', false) : undefined;
    const count = kv.count !== undefined ? parseStrictIntInRange(kv.count, env, undefined, 1, 32, 'sheet_gusset count') : undefined;
    const spacing = kv.spacing !== undefined ? parseStrictPositiveLength(kv.spacing, env, 'sheet_gusset spacing') : undefined;
    const offset = kv.offset !== undefined ? evalLengthExpr(kv.offset, env, 'sheet_gusset offset') : undefined;
    if (offset !== undefined && !Number.isFinite(offset)) throw new Error('sheet_gusset offset must be finite');
    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) throw new Error(`sheet_gusset failed on "${targetId}": ${slice.errorMessage}`);
    const face = resolveBendFace(slice.body, kv.face ?? 'inner', targetId, 'sheet_gusset');
    const node: ModelNode = {
      kind: 'sheet-gusset',
      parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
      face,
      width,
      leg1,
      ...(leg2 !== undefined ? { leg2 } : {}),
      ...(profile !== undefined ? { profile } : {}),
      ...(stamped !== undefined ? { stamped } : {}),
      ...(count !== undefined ? { count } : {}),
      ...(spacing !== undefined ? { spacing } : {}),
      ...(offset !== undefined ? { offset } : {}),
    };
    const idx = emitProbeAndPush(ctx, node, 'sheet_gusset');
    finalizeTargetModifier(localBodies, targetId, outId, target, idx);
    return true;
  }

  if ((m = text.match(/^sheet_extruded_hole\s+(.+)$/i))) {
    const { targetId, aliasId, rest } = splitTargetAndAsAlias(m[1], 'sheet_extruded_hole');
    const target = localBodies.get(targetId);
    if (!target || target.consumed) throw new Error(`Unknown body "${targetId}" in sheet_extruded_hole`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SHEET_EXTRUDED_HOLE_KEYS, 'sheet_extruded_hole');
    const outId = parseOptionalAsId(kv, aliasId, targetId, localBodies);
    const innerDiameter = parseStrictPositiveLength(kv.d, env, 'sheet_extruded_hole d');
    const height = parseStrictPositiveLength(kv.h, env, 'sheet_extruded_hole h');
    const wallThickness = kv.wall !== undefined ? parseStrictPositiveLength(kv.wall, env, 'sheet_extruded_hole wall') : undefined;
    const flare = kv.flare !== undefined ? parseNonNegativeLength(kv.flare, env, 0, 'sheet_extruded_hole flare') : undefined;
    const count = kv.count !== undefined ? parseStrictIntInRange(kv.count, env, undefined, 1, 32, 'sheet_extruded_hole count') : undefined;
    const spacing = kv.spacing !== undefined ? parseStrictPositiveLength(kv.spacing, env, 'sheet_extruded_hole spacing') : undefined;
    const angle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'sheet_extruded_hole angle') : undefined;
    const direction = resolveDirOpt(kv.dir, 'sheet_extruded_hole');
    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) throw new Error(`sheet_extruded_hole failed on "${targetId}": ${slice.errorMessage}`);
    const resolvedFace = resolveSheetSkinSemanticFace(slice.body, kv.face ?? 'top', targetId, 'sheet_extruded_hole');
    const face = resolvedFace.name;
    const center = parseCenter2D(kv.at, env, resolvedFace.centerUV, 'sheet_extruded_hole at');
    const node: ModelNode = {
      kind: 'sheet-extruded-hole',
      parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
      face,
      center,
      innerDiameter,
      height,
      ...(wallThickness !== undefined ? { wallThickness } : {}),
      ...(flare !== undefined ? { flare } : {}),
      ...(count !== undefined ? { count } : {}),
      ...(spacing !== undefined ? { spacing } : {}),
      ...(angle !== undefined ? { angle } : {}),
      ...(direction !== undefined ? { direction } : {}),
    };
    const idx = emitProbeAndPush(ctx, node, 'sheet_extruded_hole');
    finalizeTargetModifier(localBodies, targetId, outId, target, idx);
    return true;
  }

  if ((m = text.match(/^sheet_knockout\s+(.+)$/i))) {
    const { targetId, aliasId, rest } = splitTargetAndAsAlias(m[1], 'sheet_knockout');
    const target = localBodies.get(targetId);
    if (!target || target.consumed) throw new Error(`Unknown body "${targetId}" in sheet_knockout`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SHEET_KNOCKOUT_KEYS, 'sheet_knockout');
    const outId = parseOptionalAsId(kv, aliasId, targetId, localBodies);
    const diameter = parseStrictPositiveLength(kv.d, env, 'sheet_knockout d');
    const outerDiameter = kv.od !== undefined ? parseStrictPositiveLength(kv.od, env, 'sheet_knockout od') : undefined;
    const kerfWidth = kv.kerf !== undefined ? parseStrictPositiveLength(kv.kerf, env, 'sheet_knockout kerf') : undefined;
    const tabCount = kv.tabs !== undefined ? parseStrictIntInRange(kv.tabs, env, undefined, 1, 16, 'sheet_knockout tabs') : undefined;
    const tabWidth = kv.tab_w !== undefined ? parseStrictPositiveLength(kv.tab_w, env, 'sheet_knockout tab_w') : undefined;
    const angle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'sheet_knockout angle') : undefined;
    const depth = kv.depth !== undefined ? parseStrictPositiveLength(kv.depth, env, 'sheet_knockout depth') : undefined;
    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) throw new Error(`sheet_knockout failed on "${targetId}": ${slice.errorMessage}`);
    const resolvedFace = resolveSheetSkinSemanticFace(slice.body, kv.face ?? 'top', targetId, 'sheet_knockout');
    const face = resolvedFace.name;
    const center = parseCenter2D(kv.at, env, resolvedFace.enclosureCenterUV, 'sheet_knockout at');
    const node: ModelNode = {
      kind: 'sheet-knockout',
      parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
      face,
      center,
      diameter,
      ...(outerDiameter !== undefined ? { outerDiameter } : {}),
      ...(kerfWidth !== undefined ? { kerfWidth } : {}),
      ...(tabCount !== undefined ? { tabCount } : {}),
      ...(tabWidth !== undefined ? { tabWidth } : {}),
      ...(angle !== undefined ? { angle } : {}),
      ...(depth !== undefined ? { depth } : {}),
    };
    const idx = emitProbeAndPush(ctx, node, 'sheet_knockout');
    finalizeTargetModifier(localBodies, targetId, outId, target, idx);
    return true;
  }

  if ((m = text.match(/^sheet_lance_tab\s+(.+)$/i))) {
    const { targetId, aliasId, rest } = splitTargetAndAsAlias(m[1], 'sheet_lance_tab');
    const target = localBodies.get(targetId);
    if (!target || target.consumed) throw new Error(`Unknown body "${targetId}" in sheet_lance_tab`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SHEET_LANCE_TAB_KEYS, 'sheet_lance_tab');
    const outId = parseOptionalAsId(kv, aliasId, targetId, localBodies);
    const length = parseStrictPositiveLength(kv.len, env, 'sheet_lance_tab len');
    const width = parseStrictPositiveLength(kv.w, env, 'sheet_lance_tab w');
    const bendAngle = kv.bend_angle !== undefined ? evalAngleExpr(kv.bend_angle, env, 'sheet_lance_tab bend_angle') : undefined;
    const holeDiameter = kv.hole_d !== undefined ? parseNonNegativeLength(kv.hole_d, env, 0, 'sheet_lance_tab hole_d') : undefined;
    const angle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'sheet_lance_tab angle') : undefined;
    const direction = resolveDirOpt(kv.dir, 'sheet_lance_tab');
    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) throw new Error(`sheet_lance_tab failed on "${targetId}": ${slice.errorMessage}`);
    const resolvedFace = resolveSheetSkinSemanticFace(slice.body, kv.face ?? 'top', targetId, 'sheet_lance_tab');
    const face = resolvedFace.name;
    const center = parseCenter2D(kv.at, env, resolvedFace.enclosureCenterUV, 'sheet_lance_tab at');
    const node: ModelNode = {
      kind: 'sheet-lance-tab',
      parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
      face,
      center,
      length,
      width,
      ...(bendAngle !== undefined ? { bendAngle } : {}),
      ...(holeDiameter !== undefined ? { holeDiameter } : {}),
      ...(direction !== undefined ? { direction } : {}),
      ...(angle !== undefined ? { angle } : {}),
    };
    const idx = emitProbeAndPush(ctx, node, 'sheet_lance_tab');
    finalizeTargetModifier(localBodies, targetId, outId, target, idx);
    return true;
  }

  if ((m = text.match(/^sheet_bridge_lance\s+(.+)$/i))) {
    const { targetId, aliasId, rest } = splitTargetAndAsAlias(m[1], 'sheet_bridge_lance');
    const target = localBodies.get(targetId);
    if (!target || target.consumed) throw new Error(`Unknown body "${targetId}" in sheet_bridge_lance`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SHEET_BRIDGE_LANCE_KEYS, 'sheet_bridge_lance');
    const outId = parseOptionalAsId(kv, aliasId, targetId, localBodies);
    const length = parseStrictPositiveLength(kv.len, env, 'sheet_bridge_lance len');
    const width = parseStrictPositiveLength(kv.w, env, 'sheet_bridge_lance w');
    const height = parseStrictPositiveLength(kv.h, env, 'sheet_bridge_lance h');
    const legAngle = kv.leg_angle !== undefined ? evalAngleExpr(kv.leg_angle, env, 'sheet_bridge_lance leg_angle') : undefined;
    const count = kv.count !== undefined ? parseStrictIntInRange(kv.count, env, undefined, 1, 32, 'sheet_bridge_lance count') : undefined;
    const spacing = kv.spacing !== undefined ? parseStrictPositiveLength(kv.spacing, env, 'sheet_bridge_lance spacing') : undefined;
    const angle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'sheet_bridge_lance angle') : undefined;
    const direction = resolveDirOpt(kv.dir, 'sheet_bridge_lance');
    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) throw new Error(`sheet_bridge_lance failed on "${targetId}": ${slice.errorMessage}`);
    const resolvedFace = resolveSheetSkinSemanticFace(slice.body, kv.face ?? 'top', targetId, 'sheet_bridge_lance');
    const face = resolvedFace.name;
    const center = parseCenter2D(kv.at, env, resolvedFace.centerUV, 'sheet_bridge_lance at');
    const node: ModelNode = {
      kind: 'sheet-bridge-lance',
      parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
      face,
      center,
      length,
      width,
      height,
      ...(legAngle !== undefined ? { legAngle } : {}),
      ...(count !== undefined ? { count } : {}),
      ...(spacing !== undefined ? { spacing } : {}),
      ...(angle !== undefined ? { angle } : {}),
      ...(direction !== undefined ? { direction } : {}),
    };
    const idx = emitProbeAndPush(ctx, node, 'sheet_bridge_lance');
    finalizeTargetModifier(localBodies, targetId, outId, target, idx);
    return true;
  }

  if ((m = text.match(/^sheet_perforate\s+(.+)$/i))) {
    const { targetId, aliasId, rest } = splitTargetAndAsAlias(m[1], 'sheet_perforate');
    const target = localBodies.get(targetId);
    if (!target || target.consumed) throw new Error(`Unknown body "${targetId}" in sheet_perforate`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SHEET_PERFORATE_KEYS, 'sheet_perforate');
    const outId = parseOptionalAsId(kv, aliasId, targetId, localBodies);
    const pattern = kv.pattern ? unquoteStr(kv.pattern).toLowerCase() : 'round';
    if (pattern !== 'hex' && pattern !== 'round' && pattern !== 'square' && pattern !== 'slotted') {
      throw new Error(`Invalid sheet_perforate pattern "${kv.pattern}" (expected hex | round | square | slotted)`);
    }
    const holeSize = parseStrictPositiveLength(kv.hole, env, 'sheet_perforate hole');
    const pitch = parseStrictPositiveLength(kv.pitch, env, 'sheet_perforate pitch');
    const pitchY = kv.pitch_y !== undefined ? parseStrictPositiveLength(kv.pitch_y, env, 'sheet_perforate pitch_y') : undefined;
    const slotLength = kv.slot_len !== undefined ? parseStrictPositiveLength(kv.slot_len, env, 'sheet_perforate slot_len') : undefined;
    const margin = kv.margin !== undefined ? parseNonNegativeLength(kv.margin, env, 0, 'sheet_perforate margin') : undefined;
    const bendMargin = kv.bend_margin !== undefined ? parseNonNegativeLength(kv.bend_margin, env, 0, 'sheet_perforate bend_margin') : undefined;
    const angle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'sheet_perforate angle') : undefined;
    let boundarySketch: number | undefined;
    if (kv.boundary !== undefined) {
      const skId = parseIdent(kv.boundary);
      const skRec = skId ? sketches.get(skId) : undefined;
      if (!skRec) throw new Error(`Unknown sketch "${kv.boundary}" in sheet_perforate boundary`);
      boundarySketch = ctx.pushNode(skRec.profileNode);
    }
    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) throw new Error(`sheet_perforate failed on "${targetId}": ${slice.errorMessage}`);
    const face = resolveSheetSkinSemanticFace(slice.body, kv.face ?? 'top', targetId, 'sheet_perforate').name;
    const node: ModelNode = {
      kind: 'sheet-perforate',
      parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
      face,
      ...(boundarySketch !== undefined ? { boundarySketch } : {}),
      pattern,
      holeSize,
      ...(slotLength !== undefined ? { slotLength } : {}),
      pitch,
      ...(pitchY !== undefined ? { pitchY } : {}),
      ...(margin !== undefined ? { margin } : {}),
      ...(bendMargin !== undefined ? { bendMargin } : {}),
      ...(angle !== undefined ? { angle } : {}),
    };
    const idx = emitProbeAndPush(ctx, node, 'sheet_perforate');
    finalizeTargetModifier(localBodies, targetId, outId, target, idx);
    return true;
  }

  if ((m = text.match(/^sheet_lofted_flange\s+([A-Za-z_][A-Za-z0-9_]*)\s+from\s+\[([^\]]+)\]\s*(.*)$/i))) {
    const id = m[1];
    assertUniqueId(id, localBodies, 'sheet_lofted_flange');
    const secNames = splitTopLevelCommas(m[2]).map((s) => s.trim()).filter(Boolean);
    if (secNames.length !== 2) {
      throw new Error(`sheet_lofted_flange requires exactly 2 sketches [skA, skB], got ${secNames.length}`);
    }
    const skA = sketches.get(secNames[0]);
    const skB = sketches.get(secNames[1]);
    if (!skA) throw new Error(`Unknown sketch "${secNames[0]}" in sheet_lofted_flange`);
    if (!skB) throw new Error(`Unknown sketch "${secNames[1]}" in sheet_lofted_flange`);
    const kv = parseKvArgs(m[3]);
    assertAllowedKvKeys(kv, VALID_SHEET_LOFTED_KEYS, 'sheet_lofted_flange');
    const thickness = parseStrictPositiveLength(kv.t ?? kv.thickness, env, 'sheet_lofted_flange t');
    const bendRadius = parseStrictPositiveLength(kv.r ?? kv.bend_r, env, 'sheet_lofted_flange r');
    const kFactor = parseKFactorOpt(kv.k, env, 'sheet_lofted_flange');
    const forming = kv.forming ? unquoteStr(kv.forming).toLowerCase() : undefined;
    if (forming !== undefined && forming !== 'bent' && forming !== 'formed') {
      throw new Error(`Invalid sheet_lofted_flange forming "${kv.forming}" (expected bent | formed)`);
    }
    const facetsPerQuarter = kv.facets !== undefined ? parseStrictIntInRange(kv.facets, env, undefined, 1, 32, 'sheet_lofted_flange facets') : undefined;
    const side = kv.side ? unquoteStr(kv.side).toLowerCase() : undefined;
    if (side !== undefined && side !== 'outside' && side !== 'inside' && side !== 'midplane') {
      throw new Error(`Invalid sheet_lofted_flange side "${kv.side}" (expected outside | inside | midplane)`);
    }
    const seamGap = kv.seam_gap !== undefined ? parseNonNegativeLength(kv.seam_gap, env, 0, 'sheet_lofted_flange seam_gap') : undefined;
    const idxA = ctx.pushNode(skA.profileNode);
    const idxB = ctx.pushNode(skB.profileNode);
    const node: ModelNode = {
      kind: 'sheet-lofted-flange',
      sketchA: idxA,
      sketchB: idxB,
      thickness,
      bendRadius,
      kFactor,
      ...(forming !== undefined ? { forming } : {}),
      ...(facetsPerQuarter !== undefined ? { facetsPerQuarter } : {}),
      ...(side !== undefined ? { side } : {}),
      ...(seamGap !== undefined ? { seamGap } : {}),
    };
    const rootIdx = emitProbeAndPush(ctx, node, 'sheet_lofted_flange');
    const finalIdx = ctx.applyTransforms(
      rootIdx,
      parseAngleVec3(kv.rot, env, [0, 0, 0], 'sheet_lofted_flange rot'),
      parseVec3(kv.at, env, [0, 0, 0], 'length', 'sheet_lofted_flange at'),
    );
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: finalIdx, rootIdx, color: look.color, material: look.material });
    return true;
  }

  if ((m = text.match(/^sheet_path_flange\s+([A-Za-z_][A-Za-z0-9_]*)\s+(.+)$/i))) {
    const id = m[1];
    assertUniqueId(id, localBodies, 'sheet_path_flange');
    const kv = parseKvArgs(m[2]);
    assertAllowedKvKeys(kv, VALID_SHEET_PATH_FLANGE_KEYS, 'sheet_path_flange');
    if ((kv.from !== undefined) === (kv.path !== undefined)) {
      throw new Error('sheet_path_flange requires exactly one of from=<sketchId> or path=[[x1,y1],...]');
    }
    const thickness = parseStrictPositiveLength(kv.t ?? kv.thickness, env, 'sheet_path_flange t');
    const bendRadius = parseStrictPositiveLength(kv.r ?? kv.bend_r, env, 'sheet_path_flange r');
    const kFactor = parseKFactorOpt(kv.k, env, 'sheet_path_flange');
    const width = kv.width !== undefined ? parseStrictPositiveLength(kv.width, env, 'sheet_path_flange width') : undefined;
    const lenRaw = kv.len ?? kv.length;
    const length = lenRaw !== undefined ? parseStrictPositiveLength(lenRaw, env, 'sheet_path_flange len') : undefined;
    const side = kv.side ? unquoteStr(kv.side).toLowerCase() : undefined;
    if (side !== undefined && side !== 'left' && side !== 'right') {
      throw new Error(`Invalid sheet_path_flange side "${kv.side}" (expected left | right)`);
    }
    const direction = resolveDirOpt(kv.dir, 'sheet_path_flange');
    const angle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'sheet_path_flange angle') : undefined;
    const closed = kv.closed !== undefined ? parseStrictBool(kv.closed, 'sheet_path_flange closed', false) : undefined;
    const measure = kv.measure ? unquoteStr(kv.measure).toLowerCase() : undefined;
    if (measure !== undefined && measure !== 'outer' && measure !== 'inner' && measure !== 'tangent') {
      throw new Error(`Invalid sheet_path_flange measure "${kv.measure}" (expected outer | inner | tangent)`);
    }
    const position = kv.position ? unquoteStr(kv.position).toLowerCase() : undefined;
    if (position !== undefined && position !== 'material-inside' && position !== 'material-outside' && position !== 'bend-outside') {
      throw new Error(`Invalid sheet_path_flange position "${kv.position}" (expected material-inside | material-outside | bend-outside)`);
    }
    const explicitCornerR = kv.corner_r !== undefined
      ? parseStrictPositiveLength(kv.corner_r, env, 'sheet_path_flange corner_r')
      : undefined;
    let skRec: SketchRecord | undefined;
    let inlinePath: [number, number][] | undefined;
    if (kv.from !== undefined) {
      const skId = parseIdent(kv.from);
      skRec = skId ? sketches.get(skId) : undefined;
      if (!skRec) throw new Error(`Unknown sketch "${kv.from}" in sheet_path_flange`);
    } else {
      inlinePath = parse2DPathPoints(kv.path!, env, 'sheet_path_flange');
    }
    const node = buildSheetPathFlangeNode({
      skRec,
      inlinePath,
      closed,
      explicitCornerR,
      width,
      length,
      thickness,
      bendRadius,
      kFactor,
      angle,
      side,
      direction,
      measure,
      position,
      pushSketchNode: (n) => ctx.pushNode(n),
    });
    const rootIdx = emitProbeAndPush(ctx, node, 'sheet_path_flange');
    const finalIdx = ctx.applyTransforms(
      rootIdx,
      parseAngleVec3(kv.rot, env, [0, 0, 0], 'sheet_path_flange rot'),
      parseVec3(kv.at, env, [0, 0, 0], 'length', 'sheet_path_flange at'),
    );
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: finalIdx, rootIdx, color: look.color, material: look.material });
    return true;
  }

  if ((m = text.match(/^frame_clamp\s+(.+)$/i))) {
    const { id, targetId, rest } = parseFrameAttachmentHeader(m[1], 'frame_clamp');
    assertUniqueId(id, localBodies, 'frame_clamp');
    const target = localBodies.get(targetId);
    if (!target || target.consumed) throw new Error(`Unknown target "${targetId}" in frame_clamp`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_FRAME_CLAMP_KEYS, 'frame_clamp');
    const style = kv.style ? unquoteStr(kv.style).toLowerCase() : undefined;
    if (style !== undefined && style !== 'u-strap' && style !== 'p-clip') {
      throw new Error(`Invalid frame_clamp style "${kv.style}" (expected u-strap | p-clip)`);
    }
    const tubeDiameter = parseStrictPositiveLength(kv.tube_d, env, 'frame_clamp tube_d');
    const bandWidth = parseStrictPositiveLength(kv.band_w, env, 'frame_clamp band_w');
    const thickness = parseStrictPositiveLength(kv.t, env, 'frame_clamp t');
    const earLength = parseStrictPositiveLength(kv.ear_len, env, 'frame_clamp ear_len');
    const boltHoleDiameter = kv.bolt_d !== undefined ? parseNonNegativeLength(kv.bolt_d, env, 0, 'frame_clamp bolt_d') : undefined;
    const standoff = kv.standoff !== undefined ? parseNonNegativeLength(kv.standoff, env, 0, 'frame_clamp standoff') : undefined;
    const angle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'frame_clamp angle') : undefined;
    const join = kv.join !== undefined ? parseStrictBool(kv.join, 'frame_clamp join', false) : undefined;
    const center = parseCenter2D(kv.center ?? kv.at, env, [0, 0], 'frame_clamp center');
    const { side: parentSide, body: clampBody } = resolveFrameMemberBody(ctx, target, targetId, kv.member, env, 'frame_clamp');
    const face = resolveFrameAttachmentFaceName(clampBody, kv.face, targetId, 'frame_clamp', resolvePlanarSemanticFace);
    const node: ModelNode = {
      kind: 'frame-clamp',
      parent: { node: target.nodeIdx, side: parentSide },
      face,
      center,
      ...(style !== undefined ? { style } : {}),
      tubeDiameter,
      bandWidth,
      thickness,
      earLength,
      ...(boltHoleDiameter !== undefined ? { boltHoleDiameter } : {}),
      ...(standoff !== undefined ? { standoff } : {}),
      ...(angle !== undefined ? { angle } : {}),
      ...(join !== undefined ? { join } : {}),
    };
    const rootIdx = emitProbeAndPush(ctx, node, 'frame_clamp');
    const look = ctx.resolveAppearance(kv, scope);
    if (join) target.consumed = true;
    localBodies.set(id, { nodeIdx: rootIdx, rootIdx, color: look.color ?? target.color, material: look.material ?? target.material });
    return true;
  }

  if ((m = text.match(/^frame_lug\s+(.+)$/i))) {
    const { id, targetId, rest } = parseFrameAttachmentHeader(m[1], 'frame_lug');
    assertUniqueId(id, localBodies, 'frame_lug');
    const target = localBodies.get(targetId);
    if (!target || target.consumed) throw new Error(`Unknown target "${targetId}" in frame_lug`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_FRAME_LUG_KEYS, 'frame_lug');
    const style = kv.style ? unquoteStr(kv.style).toLowerCase() : undefined;
    if (style !== undefined && style !== 'single' && style !== 'clevis') {
      throw new Error(`Invalid frame_lug style "${kv.style}" (expected single | clevis)`);
    }
    const width = parseStrictPositiveLength(kv.w, env, 'frame_lug w');
    const height = parseStrictPositiveLength(kv.h, env, 'frame_lug h');
    const thickness = parseStrictPositiveLength(kv.t, env, 'frame_lug t');
    const holeDiameter = parseStrictPositiveLength(kv.hole_d, env, 'frame_lug hole_d');
    const clevisGap = kv.clevis_gap !== undefined ? parseStrictPositiveLength(kv.clevis_gap, env, 'frame_lug clevis_gap') : undefined;
    const angle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'frame_lug angle') : undefined;
    const join = kv.join !== undefined ? parseStrictBool(kv.join, 'frame_lug join', false) : undefined;
    const center = parseCenter2D(kv.center ?? kv.at, env, [0, 0], 'frame_lug center');
    const { side: parentSide, body: lugBody } = resolveFrameMemberBody(ctx, target, targetId, kv.member, env, 'frame_lug');
    const face = resolveFrameAttachmentFaceName(lugBody, kv.face, targetId, 'frame_lug', resolvePlanarSemanticFace);
    const node: ModelNode = {
      kind: 'frame-lug',
      parent: { node: target.nodeIdx, side: parentSide },
      face,
      center,
      ...(style !== undefined ? { style } : {}),
      width,
      height,
      thickness,
      holeDiameter,
      ...(clevisGap !== undefined ? { clevisGap } : {}),
      ...(angle !== undefined ? { angle } : {}),
      ...(join !== undefined ? { join } : {}),
    };
    const rootIdx = emitProbeAndPush(ctx, node, 'frame_lug');
    const look = ctx.resolveAppearance(kv, scope);
    if (join) target.consumed = true;
    localBodies.set(id, { nodeIdx: rootIdx, rootIdx, color: look.color ?? target.color, material: look.material ?? target.material });
    return true;
  }

  if ((m = text.match(/^frame_splice\s+(.+)$/i))) {
    const { id, targetId, rest } = parseFrameAttachmentHeader(m[1], 'frame_splice');
    assertUniqueId(id, localBodies, 'frame_splice');
    const target = localBodies.get(targetId);
    if (!target || target.consumed) throw new Error(`Unknown target "${targetId}" in frame_splice`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_FRAME_SPLICE_KEYS, 'frame_splice');
    const length = parseStrictPositiveLength(kv.len, env, 'frame_splice len');
    const width = parseStrictPositiveLength(kv.w, env, 'frame_splice w');
    const thickness = parseStrictPositiveLength(kv.t, env, 'frame_splice t');
    const boltDiameter = parseStrictPositiveLength(kv.bolt_d, env, 'frame_splice bolt_d');
    const chamfer = kv.chamfer !== undefined ? parseNonNegativeLength(kv.chamfer, env, 0, 'frame_splice chamfer') : undefined;
    const boltsPerSide = kv.bolts_per_side !== undefined ? parseStrictIntInRange(kv.bolts_per_side, env, undefined, 1, 16, 'frame_splice bolts_per_side') : undefined;
    const boltRows = kv.rows !== undefined ? parseStrictIntInRange(kv.rows, env, undefined, 1, 2, 'frame_splice rows') as 1 | 2 : undefined;
    const seamSpan = kv.seam_span !== undefined ? parseNonNegativeLength(kv.seam_span, env, 0, 'frame_splice seam_span') : undefined;
    const boltPitch = kv.pitch !== undefined ? parseStrictPositiveLength(kv.pitch, env, 'frame_splice pitch') : undefined;
    const rowGauge = kv.row_gauge !== undefined ? parseStrictPositiveLength(kv.row_gauge, env, 'frame_splice row_gauge') : undefined;
    const angle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'frame_splice angle') : undefined;
    const join = kv.join !== undefined ? parseStrictBool(kv.join, 'frame_splice join', false) : undefined;
    const center = parseCenter2D(kv.center ?? kv.at, env, [0, 0], 'frame_splice center');
    const { side: parentSide, body: spliceBody } = resolveFrameMemberBody(ctx, target, targetId, kv.member, env, 'frame_splice');
    const face = resolvePlanarSemanticFace(spliceBody, kv.face ?? 'top', targetId, 'frame_splice').name;
    const node: ModelNode = {
      kind: 'frame-splice',
      parent: { node: target.nodeIdx, side: parentSide },
      face,
      center,
      length,
      width,
      thickness,
      ...(chamfer !== undefined ? { chamfer } : {}),
      boltDiameter,
      ...(boltsPerSide !== undefined ? { boltsPerSide } : {}),
      ...(boltRows !== undefined ? { boltRows } : {}),
      ...(seamSpan !== undefined ? { seamSpan } : {}),
      ...(boltPitch !== undefined ? { boltPitch } : {}),
      ...(rowGauge !== undefined ? { rowGauge } : {}),
      ...(angle !== undefined ? { angle } : {}),
      ...(join !== undefined ? { join } : {}),
    };
    const rootIdx = emitProbeAndPush(ctx, node, 'frame_splice');
    const look = ctx.resolveAppearance(kv, scope);
    if (join) target.consumed = true;
    localBodies.set(id, { nodeIdx: rootIdx, rootIdx, color: look.color ?? target.color, material: look.material ?? target.material });
    return true;
  }

  return false;
}

export function collectConnectorsForNodes<T extends { readonly id: string }>(
  targetNodes: readonly ModelNode[],
  connectorRows?: ReadonlyMap<string, T> | readonly T[],
): { version: 1; rows: T[] } | undefined {
  if (!connectorRows) return undefined;
  const ids = new Set<string>();
  for (const n of targetNodes) if (n.kind === 'connector-opening') ids.add(n.row);
  if (ids.size === 0) return undefined;
  const rows: T[] = [];
  if (Array.isArray(connectorRows)) {
    for (const row of connectorRows as readonly T[]) if (ids.has(row.id)) rows.push(row);
  } else {
    const mapRows = connectorRows as ReadonlyMap<string, T>;
    for (const id of ids) {
      const row = mapRows.get(id);
      if (row) rows.push(row);
    }
  }
  if (rows.length === 0) return undefined;
  rows.sort((a, b) => a.id.localeCompare(b.id));
  return { version: 1, rows };
}
