import { bodyKey, type FrameCorners, type MemberSection, type ModelNode } from '@barocss/cad-model/doc';
import {
  assertAllowedKvKeys,
  dot3,
  evalAngleExpr,
  evalLengthExpr,
  evalScalarExpr,
  formatKernelEvalError,
  parseAngleVec3,
  parseIdent,
  parseKvArgs,
  parseQuotedString,
  parseStrictBool,
  parseVec3,
  splitTopLevelCommas,
} from './parseHelpers.js';
import { evaluateBarocadDocCached } from './sliceEvalCache.js';
import { SHELL_OPEN_DIRS, type BodyRecord, type GeometryScopeSpec, type SliceBody, type SliceEvaluatorContext } from './types.js';

const VALID_FRAME_KEYS: ReadonlySet<string> = new Set([
  'path', 'segments', 'profile', 'size', 'od', 'd', 'wall', 't',
  'flange', 'web', 'r', 'corner', 'tee', 'gap', 'closed',
  'at', 'rot', 'color', 'material',
]);
const VALID_GUSSET_KEYS: ReadonlySet<string> = new Set([
  'point', 'members', 'legs', 't', 'thickness', 'clip', 'offset', 'along', 'color', 'material',
]);
const VALID_END_CAP_KEYS: ReadonlySet<string> = new Set([
  'member', 'end', 'fit', 't', 'thickness', 'color', 'material',
]);
const VALID_FRAME_BASE_PLATE_KEYS: ReadonlySet<string> = new Set([
  'member', 'face', 'center', 'w', 'len', 't', 'thickness', 'r', 'corner_r',
  'bolts', 'bolt_d', 'margin', 'angle', 'join', 'color', 'material',
]);
const VALID_FRAME_CORNER_BRACKET_KEYS: ReadonlySet<string> = new Set([
  'style', 'leg_len', 'leg_h', 'w', 't', 'gusset_t', 'bolt_d', 'slot_len', 'holes',
  'axis', 'at', 'rot', 'color', 'material',
]);
const VALID_WELD_BEAD_KEYS: ReadonlySet<string> = new Set([
  'member', 'end', 'gusset', 'cap', 'leg', 'inner', 'color', 'material',
]);

function unquoteStr(raw: string): string {
  return (parseQuotedString(raw) ?? raw).trim();
}

function parse2DLengthPair(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  fallback: [number, number],
  label: string,
): [number, number] {
  if (raw === undefined) return fallback;
  const t = raw.trim();
  if (!t.startsWith('[') || !t.endsWith(']')) {
    throw new Error(`Invalid ${label} "${raw}" (expected [u, v])`);
  }
  const parts = splitTopLevelCommas(t.slice(1, -1));
  if (parts.length !== 2) throw new Error(`${label} must have exactly 2 length values`);
  const u = evalLengthExpr(parts[0], env, `${label}[0]`);
  const v = evalLengthExpr(parts[1], env, `${label}[1]`);
  if (!Number.isFinite(u) || !Number.isFinite(v)) {
    throw new Error(`${label} must contain finite coordinates, got "${raw}"`);
  }
  return [u, v];
}

function resolveFrameBasePlateFaceName(body: SliceBody, rawFace: string, targetId: string): string {
  const cleaned = unquoteStr(rawFace);
  const lower = cleaned.toLowerCase();
  const dirVec = SHELL_OPEN_DIRS[lower];
  if (dirVec) {
    let bestName: string | undefined;
    let bestProj = -Infinity;
    for (const f of body.mesh.faces) {
      if (!f.name || !f.normal || !f.centroid) continue;
      if (dot3(f.normal, dirVec) > 0.85) {
        const proj = dot3(f.centroid, dirVec);
        if (proj > bestProj) {
          bestProj = proj;
          bestName = f.name;
        }
      }
    }
    if (!bestName) {
      throw new Error(`frame_base_plate could not find a "${lower}" face on "${targetId}"`);
    }
    return bestName;
  }
  const exact =
    body.mesh.faces.find((f) => f.name === cleaned) ??
    body.mesh.faces.find((f) => f.name?.replace(/#\d+$/, '') === cleaned);
  if (exact?.name) return exact.name;
  const reqSuffix = cleaned.replace(/^n\d+\./, '');
  const reqBase = reqSuffix.replace(/#\d+$/, '');
  const matches = body.mesh.faces.filter((f) => {
    if (!f.name) return false;
    const s = f.name.replace(/^n\d+\./, '');
    return s === reqSuffix || s.replace(/#\d+$/, '') === reqBase;
  });
  const uniqueBases = new Set(matches.map((f) => f.name!.replace(/#\d+$/, '')));
  if (uniqueBases.size === 1) return matches[0].name!;
  throw new Error(`frame_base_plate could not find face "${cleaned}" on "${targetId}"`);
}

function parseAxisOpt(raw: string | undefined, construct: string): 'x' | 'y' | 'z' {
  if (raw === undefined) return 'z';
  const cleaned = unquoteStr(raw).toLowerCase();
  if (cleaned === 'x' || cleaned === 'y' || cleaned === 'z') return cleaned;
  throw new Error(`Invalid ${construct} axis "${raw}" (expected x | y | z)`);
}

function applyBracketAxisAndTransforms(
  ctx: SliceEvaluatorContext,
  rootIdx: number,
  axis: 'x' | 'y' | 'z',
  rot: [number, number, number],
  at: [number, number, number],
): number {
  const axisRot: [number, number, number] = axis === 'x' ? [0, 90, 0] : axis === 'y' ? [-90, 0, 0] : [0, 0, 0];
  const afterAxis = axis === 'z' ? rootIdx : ctx.applyTransforms(rootIdx, axisRot, [0, 0, 0]);
  return ctx.applyTransforms(afterAxis, rot, at);
}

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

function parseFramePointList(raw: string | undefined, env: Readonly<Record<string, number>>): [number, number, number][] {
  if (!raw) throw new Error('frame requires path=[[x1,y1,z1], [x2,y2,z2], ...]');
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error(`Invalid frame path "${raw}" (expected [[x1,y1,z1], ...])`);
  }
  const items = splitTopLevelBrackets(trimmed.slice(1, -1));
  if (items.length < 2) {
    throw new Error('frame path requires at least 2 3D points');
  }
  return items.map((item, idx) => {
    const pt = parseVec3(item, env, [0, 0, 0], 'length', `frame path[${idx}]`);
    if (!pt.every((v) => Number.isFinite(v))) {
      throw new Error(`frame path[${idx}] must contain finite coordinates`);
    }
    return pt;
  });
}

function parseFramePairList(
  raw: string,
  env: Readonly<Record<string, number>>,
  pointCount: number,
  label: string,
): [number, number][] {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error(`Invalid ${label} "${raw}" (expected [[i,j], ...])`);
  }
  const items = splitTopLevelBrackets(trimmed.slice(1, -1));
  if (items.length === 0) throw new Error(`${label} cannot be empty`);
  const seen = new Set<string>();
  return items.map((item, idx) => {
    const t = item.trim();
    if (!t.startsWith('[') || !t.endsWith(']')) {
      throw new Error(`Invalid ${label}[${idx}] "${item}" (expected [i, j])`);
    }
    const parts = splitTopLevelCommas(t.slice(1, -1));
    if (parts.length !== 2) {
      throw new Error(`${label}[${idx}] must have exactly 2 vertex indices`);
    }
    const a = evalScalarExpr(parts[0], env, `${label}[${idx}][0]`);
    const b = evalScalarExpr(parts[1], env, `${label}[${idx}][1]`);
    if (
      !Number.isInteger(a) || !Number.isInteger(b) ||
      a < 0 || a >= pointCount || b < 0 || b >= pointCount
    ) {
      throw new Error(`${label}[${idx}] indices [${a}, ${b}] out of range [0..${pointCount - 1}]`);
    }
    if (a === b) throw new Error(`${label}[${idx}] cannot connect point ${a} to itself`);
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (seen.has(key)) throw new Error(`Duplicate frame segment [${a}, ${b}]`);
    seen.add(key);
    return [a, b];
  });
}

function parsePositivePair(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  label: string,
): [number, number] {
  if (!raw) throw new Error(`${label} is required`);
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error(`Invalid ${label} "${raw}" (expected [a, b])`);
  }
  const parts = splitTopLevelCommas(trimmed.slice(1, -1));
  if (parts.length !== 2) throw new Error(`${label} must have exactly 2 length values`);
  const a = evalLengthExpr(parts[0], env, `${label}[0]`);
  const b = evalLengthExpr(parts[1], env, `${label}[1]`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) {
    throw new Error(`${label} must contain 2 positive finite lengths, got "${raw}"`);
  }
  return [a, b];
}

function parseFrameSection(kv: Record<string, string>, env: Readonly<Record<string, number>>): MemberSection {
  if (kv.wall !== undefined && kv.t !== undefined) {
    throw new Error('frame: specify wall or t, not both');
  }
  if (kv.od !== undefined && kv.d !== undefined) {
    throw new Error('frame: specify od or d, not both');
  }
  const profileRaw = (parseIdent(kv.profile) ?? (kv.profile ?? 'rect')).toLowerCase();
  const wallRaw = kv.wall ?? kv.t;
  const r = kv.r !== undefined ? evalLengthExpr(kv.r, env, 'frame r') : 0;
  if (!Number.isFinite(r) || r < 0) {
    throw new Error(`frame r must be finite and >= 0, got "${kv.r}"`);
  }

  if (profileRaw === 'rect') {
    const [width, height] = parsePositivePair(kv.size, env, 'frame size');
    if (wallRaw === undefined) throw new Error('frame profile=rect requires wall=<mm>');
    const wall = evalLengthExpr(wallRaw, env, 'frame wall');
    const maxWall = Math.min(width, height) / 2 - 0.1;
    if (!Number.isFinite(wall) || wall <= 0 || wall >= maxWall) {
      throw new Error(`frame wall must satisfy 0 < wall < min(w,h)/2 - 0.1 (${maxWall.toFixed(2)}), got "${wallRaw}"`);
    }
    if (r >= Math.min(width, height) / 2) {
      throw new Error(`frame r (${r}) must be < min(w,h)/2 (${Math.min(width, height) / 2})`);
    }
    return { kind: 'rect-tube', width, height, wall, outerRadius: r };
  }

  if (profileRaw === 'round') {
    const odRaw = kv.od ?? kv.d;
    if (odRaw === undefined) throw new Error('frame profile=round requires od=<mm>');
    const diameter = evalLengthExpr(odRaw, env, 'frame od');
    if (!Number.isFinite(diameter) || diameter <= 0) {
      throw new Error(`frame od must be positive finite, got "${odRaw}"`);
    }
    if (wallRaw === undefined) throw new Error('frame profile=round requires wall=<mm>');
    const wall = evalLengthExpr(wallRaw, env, 'frame wall');
    const maxWall = diameter / 2 - 0.1;
    if (!Number.isFinite(wall) || wall <= 0 || wall >= maxWall) {
      throw new Error(`frame wall must satisfy 0 < wall < od/2 - 0.1 (${maxWall.toFixed(2)}), got "${wallRaw}"`);
    }
    return { kind: 'round-tube', diameter, wall };
  }

  if (profileRaw === 'ibeam' || profileRaw === 'i-beam') {
    const [height, width] = parsePositivePair(kv.size, env, 'frame size');
    const web = kv.web !== undefined
      ? evalLengthExpr(kv.web, env, 'frame web')
      : Math.max(1, Math.min(width, height) * 0.1);
    const flange = kv.flange !== undefined
      ? evalLengthExpr(kv.flange, env, 'frame flange')
      : Math.max(1, Math.min(width, height) * 0.15);
    if (!Number.isFinite(web) || web <= 0 || web >= width) {
      throw new Error(`frame web (${web}) must satisfy 0 < web < width (${width})`);
    }
    if (!Number.isFinite(flange) || flange <= 0 || 2 * flange >= height) {
      throw new Error(`frame flange (${flange}) must satisfy 0 < 2*flange < height (${height})`);
    }
    return { kind: 'i-beam', height, width, web, flange, rootRadius: r, toeRadius: 0, flangeSlope: 0 };
  }

  if (profileRaw === 'channel') {
    const [height, width] = parsePositivePair(kv.size, env, 'frame size');
    const web = kv.web !== undefined
      ? evalLengthExpr(kv.web, env, 'frame web')
      : Math.max(1, Math.min(width, height) * 0.1);
    const flange = kv.flange !== undefined
      ? evalLengthExpr(kv.flange, env, 'frame flange')
      : Math.max(1, Math.min(width, height) * 0.15);
    if (!Number.isFinite(web) || web <= 0 || web >= width) {
      throw new Error(`frame web (${web}) must satisfy 0 < web < width (${width})`);
    }
    if (!Number.isFinite(flange) || flange <= 0 || 2 * flange >= height) {
      throw new Error(`frame flange (${flange}) must satisfy 0 < 2*flange < height (${height})`);
    }
    return { kind: 'channel', height, width, web, flange, rootRadius: r };
  }

  if (profileRaw === 'angle') {
    const [legX, legY] = parsePositivePair(kv.size, env, 'frame size');
    if (wallRaw === undefined) throw new Error('frame profile=angle requires wall=<mm>');
    const thickness = evalLengthExpr(wallRaw, env, 'frame wall');
    if (!Number.isFinite(thickness) || thickness <= 0 || thickness >= Math.min(legX, legY)) {
      throw new Error(`frame wall (${thickness}) must satisfy 0 < wall < min(legX, legY)`);
    }
    return { kind: 'angle', legX, legY, thickness, rootRadius: r, toeRadius: 0 };
  }

  throw new Error(`Invalid frame profile "${kv.profile}" (expected rect | round | ibeam | channel | angle)`);
}

function parseFrameCorners(kv: Record<string, string>, env: Readonly<Record<string, number>>): FrameCorners | undefined {
  const out: FrameCorners = {};
  if (kv.corner !== undefined) {
    const c = (parseIdent(kv.corner) ?? kv.corner).toLowerCase();
    if (c === 'miter' || c === 'mitre') out.default = 'mitre';
    else if (c === 'butt' || c === 'cope' || c === 'none') out.default = c;
    else throw new Error(`Invalid frame corner "${kv.corner}" (expected miter | butt | cope | none)`);
  } else {
    out.default = 'mitre';
  }
  if (kv.tee !== undefined) {
    const t = (parseIdent(kv.tee) ?? kv.tee).toLowerCase();
    if (t === 'butt' || t === 'cope' || t === 'none') out.tee = t;
    else throw new Error(`Invalid frame tee "${kv.tee}" (expected butt | cope | none)`);
  }
  if (kv.gap !== undefined) {
    const gap = evalLengthExpr(kv.gap, env, 'frame gap');
    if (!Number.isFinite(gap) || gap < 0) {
      throw new Error(`frame gap must be finite and >= 0, got "${kv.gap}"`);
    }
    out.gap = gap;
  }
  return out;
}

/**
 * Emits BaroCAD Wave-5B / Wave-6D-1 structural frame statements backed by `@barocss/cad-frames` native nodes:
 * `frame`, `gusset`, `end_cap`, `frame_base_plate`, `frame_corner_bracket`, and `weld_bead`.
 * Note: TPMS `lattice` is plugin-only (`@barocss/plugin-lattice-3mf`) and intentionally excluded
 * from core `@barocss/barocad` to preserve the strict microkernel boundary.
 */
export function tryEmitFrameStatement(
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): boolean {
  // 1. frame <id> path=[[x,y,z], ...] [segments=[[i,j],...]] [profile=rect|round|ibeam|channel|angle] ...
  if (/^frame\b/i.test(text)) {
    const m = text.match(/^frame\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
    if (!m) {
      throw new Error('frame requires syntax: frame <id> path=[[x1,y1,z1], ...] [profile=rect|round|ibeam|channel|angle] ...');
    }
    const [, id, rest] = m;
    if (localBodies.has(id)) {
      throw new Error(`Duplicate body identifier "${id}" in the same scope`);
    }
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_FRAME_KEYS, 'frame');
    const points = parseFramePointList(kv.path, env);
    const closed = parseStrictBool(kv.closed, 'closed', false);
    if (closed && kv.segments !== undefined) {
      throw new Error('frame: cannot combine closed=true with explicit segments=');
    }
    let segments: [number, number][];
    if (kv.segments !== undefined) {
      segments = parseFramePairList(kv.segments, env, points.length, 'frame segments');
    } else {
      segments = [];
      for (let i = 0; i < points.length - 1; i++) segments.push([i, i + 1]);
      if (closed) {
        if (points.length < 3) throw new Error('frame closed=true requires at least 3 points');
        segments.push([points.length - 1, 0]);
      }
    }
    for (const [a, b] of segments) {
      const pa = points[a];
      const pb = points[b];
      if (Math.hypot(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]) < 1e-3) {
        throw new Error(`frame segment [${a}, ${b}] has near-zero length (< 0.001 mm)`);
      }
    }
    const section = parseFrameSection(kv, env);
    const corners = parseFrameCorners(kv, env);
    const frameNode: Extract<ModelNode, { kind: 'frame' }> = {
      kind: 'frame',
      points,
      segments,
      section,
      ...(corners ? { corners } : {}),
    };
    const frameIdx = ctx.pushNode(frameNode);
    const finalIdx = ctx.applyTransforms(
      frameIdx,
      parseAngleVec3(kv.rot, env, [0, 0, 0], 'frame rot'),
      parseVec3(kv.at, env, [0, 0, 0], 'length', 'frame at'),
    );
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, {
      nodeIdx: finalIdx,
      rootIdx: frameIdx,
      color: look.color,
      material: look.material,
      ...(segments.length > 1 ? { partCount: segments.length } : {}),
    });
    return true;
  }

  // 2. gusset <id> on <frameId> point=<idx> [members=[m0,m1]] legs=[l1,l2] t=<mm> [clip=<mm>] [offset=<mm>] [along=1|-1]
  if (/^gusset\b/i.test(text)) {
    const m = text.match(/^gusset\s+([A-Za-z_][A-Za-z0-9_]*)\s+on\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
    if (!m) {
      throw new Error('gusset requires syntax: gusset <id> on <frameId> point=<idx> legs=[l1,l2] t=<mm>');
    }
    const [, id, frameId, rest] = m;
    if (localBodies.has(id)) {
      throw new Error(`Duplicate body identifier "${id}" in the same scope`);
    }
    const target = localBodies.get(frameId);
    if (!target || target.consumed) throw new Error(`Unknown frame "${frameId}" in gusset`);
    const frameNode = ctx.nodes[target.rootIdx];
    if (!frameNode || frameNode.kind !== 'frame') {
      throw new Error(`gusset target "${frameId}" must be a frame`);
    }
    if (target.nodeIdx !== target.rootIdx) {
      throw new Error(`gusset cannot attach to transformed frame "${frameId}" (place frame points in world coords without at=/rot=)`);
    }
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_GUSSET_KEYS, 'gusset');
    if (kv.point === undefined) throw new Error('gusset requires point=<idx>');
    const point = evalScalarExpr(kv.point, env, 'gusset point');
    if (!Number.isInteger(point) || point < 0 || point >= frameNode.points.length) {
      throw new Error(`gusset point must be an integer in [0..${frameNode.points.length - 1}], got "${kv.point}"`);
    }
    let members: [number, number] | undefined;
    if (kv.members !== undefined) {
      const mt = kv.members.trim();
      if (!mt.startsWith('[') || !mt.endsWith(']')) {
        throw new Error(`Invalid gusset members "${kv.members}" (expected [m0, m1])`);
      }
      const parts = splitTopLevelCommas(mt.slice(1, -1));
      if (parts.length !== 2) throw new Error('gusset members must have exactly 2 segment indices');
      const m0 = evalScalarExpr(parts[0], env, 'gusset members[0]');
      const m1 = evalScalarExpr(parts[1], env, 'gusset members[1]');
      if (
        !Number.isInteger(m0) || !Number.isInteger(m1) ||
        m0 < 0 || m0 >= frameNode.segments.length ||
        m1 < 0 || m1 >= frameNode.segments.length ||
        m0 === m1
      ) {
        throw new Error(`gusset members [${m0}, ${m1}] must be distinct indices in [0..${frameNode.segments.length - 1}]`);
      }
      members = [m0, m1];
    }
    const legs = parsePositivePair(kv.legs, env, 'gusset legs');
    if (kv.t !== undefined && kv.thickness !== undefined) {
      throw new Error('gusset: specify t or thickness, not both');
    }
    const tRaw = kv.t ?? kv.thickness;
    if (tRaw === undefined) throw new Error('gusset requires t=<mm>');
    const thickness = evalLengthExpr(tRaw, env, 'gusset t');
    if (!Number.isFinite(thickness) || thickness <= 0) {
      throw new Error('gusset requires positive finite thickness t');
    }
    const clip = kv.clip !== undefined ? evalLengthExpr(kv.clip, env, 'gusset clip') : undefined;
    if (clip !== undefined && (!Number.isFinite(clip) || clip < 0)) {
      throw new Error(`gusset clip must be finite and >= 0, got "${kv.clip}"`);
    }
    const offset = kv.offset !== undefined ? evalLengthExpr(kv.offset, env, 'gusset offset') : undefined;
    if (offset !== undefined && !Number.isFinite(offset)) {
      throw new Error(`gusset offset must be finite, got "${kv.offset}"`);
    }
    let along: 1 | -1 | undefined;
    if (kv.along !== undefined) {
      const aVal = evalScalarExpr(kv.along, env, 'gusset along');
      if (aVal !== 1 && aVal !== -1) throw new Error(`gusset along must be 1 or -1, got "${kv.along}"`);
      along = aVal;
    }
    const gIdx = ctx.pushNode({
      kind: 'gusset',
      frame: target.rootIdx,
      point,
      ...(members ? { members } : {}),
      ...(along !== undefined ? { along } : {}),
      legs,
      thickness,
      ...(clip !== undefined && clip > 0 ? { clip } : {}),
      ...(offset !== undefined && Math.abs(offset) > 1e-9 ? { offset } : {}),
    });
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: gIdx, rootIdx: gIdx, color: look.color, material: look.material });
    return true;
  }

  // 3. end_cap <id> on <frameId> member=<idx> [end=start|end] [fit=over|inset] t=<mm>
  if (/^end_cap\b/i.test(text)) {
    const m = text.match(/^end_cap\s+([A-Za-z_][A-Za-z0-9_]*)\s+on\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
    if (!m) {
      throw new Error('end_cap requires syntax: end_cap <id> on <frameId> member=<idx> [end=start|end] [fit=over|inset] t=<mm>');
    }
    const [, id, frameId, rest] = m;
    if (localBodies.has(id)) {
      throw new Error(`Duplicate body identifier "${id}" in the same scope`);
    }
    const target = localBodies.get(frameId);
    if (!target || target.consumed) throw new Error(`Unknown frame "${frameId}" in end_cap`);
    const frameNode = ctx.nodes[target.rootIdx];
    if (!frameNode || frameNode.kind !== 'frame') {
      throw new Error(`end_cap target "${frameId}" must be a frame`);
    }
    if (target.nodeIdx !== target.rootIdx) {
      throw new Error(`end_cap cannot attach to transformed frame "${frameId}" (place frame points in world coords without at=/rot=)`);
    }
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_END_CAP_KEYS, 'end_cap');
    if (kv.member === undefined) throw new Error('end_cap requires member=<idx>');
    const member = evalScalarExpr(kv.member, env, 'end_cap member');
    if (!Number.isInteger(member) || member < 0 || member >= frameNode.segments.length) {
      throw new Error(`end_cap member must be an integer in [0..${frameNode.segments.length - 1}], got "${kv.member}"`);
    }
    const endRaw = (parseIdent(kv.end) ?? (kv.end ?? 'start')).toLowerCase();
    if (endRaw !== 'start' && endRaw !== 'end') {
      throw new Error(`Invalid end_cap end "${kv.end}" (expected start | end)`);
    }
    const fitRaw = (parseIdent(kv.fit) ?? (kv.fit ?? 'over')).toLowerCase();
    if (fitRaw !== 'over' && fitRaw !== 'inset') {
      throw new Error(`Invalid end_cap fit "${kv.fit}" (expected over | inset)`);
    }
    if (kv.t !== undefined && kv.thickness !== undefined) {
      throw new Error('end_cap: specify t or thickness, not both');
    }
    const tRaw = kv.t ?? kv.thickness;
    if (tRaw === undefined) throw new Error('end_cap requires t=<mm>');
    const thickness = evalLengthExpr(tRaw, env, 'end_cap t');
    if (!Number.isFinite(thickness) || thickness <= 0) {
      throw new Error('end_cap requires positive finite thickness t');
    }
    const cIdx = ctx.pushNode({
      kind: 'end-cap',
      frame: target.rootIdx,
      member,
      end: endRaw,
      fit: fitRaw,
      thickness,
    });
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: cIdx, rootIdx: cIdx, color: look.color, material: look.material });
    return true;
  }

  // 4. frame_base_plate <id> on <targetId> [member=<idx>] [face=<name|bottom|top|...>] [center=[u,v]] w=<mm> len=<mm> t=<mm> [r=<mm>] [bolts=4-bolt|2-bolt|none] [bolt_d=<mm>] [margin=<mm>] [angle=<deg>] [join=true|false]
  if (/^frame_base_plate\b/i.test(text)) {
    const m = text.match(/^frame_base_plate\s+([A-Za-z_][A-Za-z0-9_]*)\s+on\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
    if (!m) {
      throw new Error('frame_base_plate requires syntax: frame_base_plate <id> on <targetId> w=<mm> len=<mm> t=<mm> [face=bottom] [member=<idx>] ...');
    }
    const [, id, targetId, rest] = m;
    if (localBodies.has(id)) {
      throw new Error(`Duplicate body identifier "${id}" in the same scope`);
    }
    const target = localBodies.get(targetId);
    if (!target || target.consumed) throw new Error(`Unknown target "${targetId}" in frame_base_plate`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_FRAME_BASE_PLATE_KEYS, 'frame_base_plate');
    if (kv.t !== undefined && kv.thickness !== undefined) {
      throw new Error('frame_base_plate: specify t or thickness, not both');
    }
    if (kv.r !== undefined && kv.corner_r !== undefined) {
      throw new Error('frame_base_plate: specify r or corner_r, not both');
    }
    const width = evalLengthExpr(kv.w ?? '', env, 'frame_base_plate w');
    const length = evalLengthExpr(kv.len ?? '', env, 'frame_base_plate len');
    const thickness = evalLengthExpr(kv.t ?? kv.thickness ?? '', env, 'frame_base_plate t');
    if (!Number.isFinite(width) || width < 4) throw new Error(`frame_base_plate w must be finite and >= 4 mm, got "${kv.w}"`);
    if (!Number.isFinite(length) || length < 4) throw new Error(`frame_base_plate len must be finite and >= 4 mm, got "${kv.len}"`);
    if (!Number.isFinite(thickness) || thickness < 0.5) throw new Error(`frame_base_plate t must be finite and >= 0.5 mm, got "${kv.t ?? kv.thickness}"`);
    const rRaw = kv.r ?? kv.corner_r;
    const cornerRadius = rRaw !== undefined ? evalLengthExpr(rRaw, env, 'frame_base_plate r') : undefined;
    if (cornerRadius !== undefined) {
      if (!Number.isFinite(cornerRadius) || cornerRadius < 0 || cornerRadius > Math.min(width, length) / 2 - 0.1) {
        throw new Error(`frame_base_plate r (${cornerRadius}) must satisfy 0 <= r <= min(w,len)/2 - 0.1`);
      }
    }
    const boltsRaw = kv.bolts !== undefined ? unquoteStr(kv.bolts).toLowerCase() : '4-bolt';
    if (boltsRaw !== '4-bolt' && boltsRaw !== '2-bolt' && boltsRaw !== 'none') {
      throw new Error(`Invalid frame_base_plate bolts "${kv.bolts}" (expected 4-bolt | 2-bolt | none)`);
    }
    const boltHoleDiameter = kv.bolt_d !== undefined ? evalLengthExpr(kv.bolt_d, env, 'frame_base_plate bolt_d') : undefined;
    const boltMargin = kv.margin !== undefined ? evalLengthExpr(kv.margin, env, 'frame_base_plate margin') : undefined;
    if (boltsRaw !== 'none') {
      const effD = boltHoleDiameter ?? 10;
      const effMargin = boltMargin ?? 12;
      if (!Number.isFinite(effD) || effD < 1) throw new Error(`frame_base_plate bolt_d must be finite and >= 1 mm`);
      if (!Number.isFinite(effMargin) || effMargin < effD / 2 + 0.5) {
        throw new Error(`frame_base_plate margin (${effMargin}) must be >= bolt_d/2 + 0.5 (${effD / 2 + 0.5})`);
      }
    } else {
      if (boltHoleDiameter !== undefined && (!Number.isFinite(boltHoleDiameter) || boltHoleDiameter < 0)) {
        throw new Error('frame_base_plate bolt_d must be finite and >= 0');
      }
      if (boltMargin !== undefined && (!Number.isFinite(boltMargin) || boltMargin < 0)) {
        throw new Error('frame_base_plate margin must be finite and >= 0');
      }
    }
    const angle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'frame_base_plate angle') : undefined;
    if (angle !== undefined && !Number.isFinite(angle)) {
      throw new Error(`frame_base_plate angle must be finite, got "${kv.angle}"`);
    }
    const join = parseStrictBool(kv.join, 'join', false);
    const center = parse2DLengthPair(kv.center, env, [0, 0], 'frame_base_plate center');

    const rootNode = ctx.nodes[target.rootIdx];
    const isMultiFrame = rootNode?.kind === 'frame' && rootNode.segments.length > 1;
    let side: 'solid' | `part${number}` = 'solid';
    if (kv.member !== undefined) {
      if (!rootNode || rootNode.kind !== 'frame') {
        throw new Error(`frame_base_plate member= requires a frame target (got "${targetId}")`);
      }
      const member = evalScalarExpr(kv.member, env, 'frame_base_plate member');
      if (!Number.isInteger(member) || member < 0 || member >= rootNode.segments.length) {
        throw new Error(`frame_base_plate member must be an integer in [0..${rootNode.segments.length - 1}], got "${kv.member}"`);
      }
      side = isMultiFrame ? `part${member}` : 'solid';
    } else if (isMultiFrame) {
      throw new Error(`frame_base_plate on multi-member frame "${targetId}" requires member=<0..${rootNode.segments.length - 1}>`);
    }

    let targetBody: SliceBody | undefined;
    if (side === 'solid') {
      const slice = ctx.evaluateTargetSlice(target.nodeIdx);
      if (!slice.ok) throw new Error(`frame_base_plate cannot inspect target "${targetId}": ${slice.errorMessage}`);
      targetBody = slice.body;
    } else {
      const { subDoc, targetIdx } = ctx.buildNodeSliceDoc([target.nodeIdx]);
      const probe = evaluateBarocadDocCached(subDoc);
      if (!probe.ok) throw new Error(`frame_base_plate cannot inspect frame "${targetId}": ${formatKernelEvalError(probe.error)}`);
      const wantKey = bodyKey({ node: targetIdx, side }, subDoc.nodes);
      targetBody = probe.bodies.find((b) => b.key === wantKey);
      if (!targetBody) throw new Error(`frame_base_plate could not find member "${side}" on "${targetId}"`);
    }
    const face = resolveFrameBasePlateFaceName(targetBody, kv.face ?? 'bottom', targetId);
    const bpIdx = ctx.pushNode({
      kind: 'frame-base-plate',
      parent: { node: target.nodeIdx, side },
      face,
      center,
      width,
      length,
      thickness,
      ...(cornerRadius !== undefined && cornerRadius > 0 ? { cornerRadius } : {}),
      boltPattern: boltsRaw,
      ...(boltHoleDiameter !== undefined ? { boltHoleDiameter } : {}),
      ...(boltMargin !== undefined ? { boltMargin } : {}),
      ...(angle !== undefined && Math.abs(angle) > 1e-9 ? { angle } : {}),
      ...(join ? { join: true } : {}),
    });
    if (join) target.consumed = true;
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: bpIdx, rootIdx: bpIdx, color: look.color, material: look.material });
    return true;
  }

  // 5. frame_corner_bracket <id> leg_len=<mm> leg_h=<mm> w=<mm> t=<mm> [style=twin-side|center|none] [gusset_t=<mm>] [bolt_d=<mm>] [slot_len=<mm>] [holes=1|2] [axis=x|y|z] [at=...] [rot=...]
  if (/^frame_corner_bracket\b/i.test(text)) {
    const m = text.match(/^frame_corner_bracket\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
    if (!m) {
      throw new Error('frame_corner_bracket requires syntax: frame_corner_bracket <id> leg_len=<mm> leg_h=<mm> w=<mm> t=<mm> ...');
    }
    const [, id, rest] = m;
    if (localBodies.has(id)) {
      throw new Error(`Duplicate body identifier "${id}" in the same scope`);
    }
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_FRAME_CORNER_BRACKET_KEYS, 'frame_corner_bracket');
    const styleRaw = kv.style !== undefined ? unquoteStr(kv.style).toLowerCase() : 'twin-side';
    if (styleRaw !== 'twin-side' && styleRaw !== 'center' && styleRaw !== 'none') {
      throw new Error(`Invalid frame_corner_bracket style "${kv.style}" (expected twin-side | center | none)`);
    }
    const legLength = evalLengthExpr(kv.leg_len ?? '', env, 'frame_corner_bracket leg_len');
    const legHeight = evalLengthExpr(kv.leg_h ?? '', env, 'frame_corner_bracket leg_h');
    const width = evalLengthExpr(kv.w ?? '', env, 'frame_corner_bracket w');
    const wallThickness = evalLengthExpr(kv.t ?? '', env, 'frame_corner_bracket t');
    if (!Number.isFinite(legLength) || legLength < 18) throw new Error('frame_corner_bracket leg_len must be finite and >= 18 mm');
    if (!Number.isFinite(legHeight) || legHeight < 18) throw new Error('frame_corner_bracket leg_h must be finite and >= 18 mm');
    if (!Number.isFinite(width) || width < 12) throw new Error('frame_corner_bracket w must be finite and >= 12 mm');
    if (!Number.isFinite(wallThickness) || wallThickness < 2.5) throw new Error('frame_corner_bracket t must be finite and >= 2.5 mm');
    if (wallThickness > Math.min(legLength, legHeight) * 0.4) {
      throw new Error(`frame_corner_bracket t (${wallThickness}) must be <= 0.4 * min(leg_len, leg_h)`);
    }
    const gussetThickness = kv.gusset_t !== undefined ? evalLengthExpr(kv.gusset_t, env, 'frame_corner_bracket gusset_t') : undefined;
    if (gussetThickness !== undefined) {
      if (!Number.isFinite(gussetThickness) || (styleRaw !== 'none' && gussetThickness < 2)) {
        throw new Error('frame_corner_bracket gusset_t must be finite and >= 2 mm when gussets are enabled');
      }
      if (styleRaw === 'twin-side' && gussetThickness * 2 >= width - 4) {
        throw new Error(`frame_corner_bracket twin-side gusset_t (2 * ${gussetThickness}) leaves insufficient pocket inside w (${width})`);
      }
      if (styleRaw === 'center' && gussetThickness >= width - 6) {
        throw new Error(`frame_corner_bracket center gusset_t (${gussetThickness}) leaves insufficient clearance inside w (${width})`);
      }
    }
    const boltDiameter = kv.bolt_d !== undefined ? evalLengthExpr(kv.bolt_d, env, 'frame_corner_bracket bolt_d') : undefined;
    if (boltDiameter !== undefined && (!Number.isFinite(boltDiameter) || boltDiameter < 0 || (boltDiameter > 0 && boltDiameter < 2))) {
      throw new Error('frame_corner_bracket bolt_d must be 0 or finite >= 2 mm');
    }
    const slotLength = kv.slot_len !== undefined ? evalLengthExpr(kv.slot_len, env, 'frame_corner_bracket slot_len') : undefined;
    if (slotLength !== undefined && (!Number.isFinite(slotLength) || slotLength < 0)) {
      throw new Error('frame_corner_bracket slot_len must be finite and >= 0 mm');
    }
    let holesPerLeg: 1 | 2 | undefined;
    if (kv.holes !== undefined) {
      const hVal = evalScalarExpr(kv.holes, env, 'frame_corner_bracket holes');
      if (hVal !== 1 && hVal !== 2) throw new Error(`frame_corner_bracket holes must be 1 or 2, got "${kv.holes}"`);
      holesPerLeg = hVal;
    }
    const axis = parseAxisOpt(kv.axis, 'frame_corner_bracket');
    const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'frame_corner_bracket rot');
    const at = parseVec3(kv.at, env, [0, 0, 0], 'length', 'frame_corner_bracket at');
    const uprightOnly = axis === 'z' && Math.abs(rot[0]) < 1e-9 && Math.abs(rot[1]) < 1e-9;
    const nodeIdx = ctx.pushNode({
      kind: 'frame-corner-bracket',
      gussetStyle: styleRaw,
      legLength,
      legHeight,
      width,
      wallThickness,
      ...(gussetThickness !== undefined ? { gussetThickness } : {}),
      ...(boltDiameter !== undefined ? { boltDiameter } : {}),
      ...(slotLength !== undefined ? { slotLength } : {}),
      ...(holesPerLeg !== undefined ? { holesPerLeg } : {}),
      ...(uprightOnly && (Math.abs(at[0]) > 1e-9 || Math.abs(at[1]) > 1e-9) ? { center: [at[0], at[1]] as [number, number] } : {}),
      ...(uprightOnly && Math.abs(at[2]) > 1e-9 ? { from: at[2] } : {}),
      ...(uprightOnly && Math.abs(rot[2]) > 1e-9 ? { rotation: rot[2] } : {}),
    });
    const finalIdx = uprightOnly ? nodeIdx : applyBracketAxisAndTransforms(ctx, nodeIdx, axis, rot, at);
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: finalIdx, rootIdx: nodeIdx, color: look.color, material: look.material });
    return true;
  }

  // 6. weld_bead <id> on <frameId> {member=<idx> end=start|end | gusset=<gussetId> | cap=<capId>} leg=<mm> [inner=true|false]
  if (/^weld_bead\b/i.test(text)) {
    const m = text.match(/^weld_bead\s+([A-Za-z_][A-Za-z0-9_]*)\s+on\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
    if (!m) {
      throw new Error('weld_bead requires syntax: weld_bead <id> on <frameId> {member=<idx> end=start|end | gusset=<id>} leg=<mm>');
    }
    const [, id, frameId, rest] = m;
    if (localBodies.has(id)) {
      throw new Error(`Duplicate body identifier "${id}" in the same scope`);
    }
    const target = localBodies.get(frameId);
    if (!target || target.consumed) throw new Error(`Unknown frame "${frameId}" in weld_bead`);
    const frameNode = ctx.nodes[target.rootIdx];
    if (!frameNode || frameNode.kind !== 'frame') {
      throw new Error(`weld_bead target "${frameId}" must be a frame`);
    }
    if (target.nodeIdx !== target.rootIdx) {
      throw new Error(`weld_bead cannot attach to transformed frame "${frameId}" (place frame points in world coords without at=/rot=)`);
    }
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_WELD_BEAD_KEYS, 'weld_bead');
    const hasMember = kv.member !== undefined || kv.end !== undefined;
    const hasGusset = kv.gusset !== undefined;
    const hasCap = kv.cap !== undefined;
    if ([hasMember, hasGusset, hasCap].filter(Boolean).length !== 1) {
      throw new Error('weld_bead requires exactly one target: (member=<idx> end=start|end), gusset=<id>, or cap=<id>');
    }
    if (kv.leg === undefined) throw new Error('weld_bead requires leg=<mm>');
    const leg = evalLengthExpr(kv.leg, env, 'weld_bead leg');
    if (!Number.isFinite(leg) || leg <= 0) {
      throw new Error(`weld_bead leg must be finite and > 0 mm, got "${kv.leg}"`);
    }
    const inner = kv.inner !== undefined ? parseStrictBool(kv.inner, 'inner', false) : false;
    let on: { member: number; end: 'start' | 'end' } | { gusset: number } | { cap: number };
    if (hasMember) {
      if (kv.member === undefined || kv.end === undefined) {
        throw new Error('weld_bead member target requires both member=<idx> and end=start|end');
      }
      const member = evalScalarExpr(kv.member, env, 'weld_bead member');
      if (!Number.isInteger(member) || member < 0 || member >= frameNode.segments.length) {
        throw new Error(`weld_bead member must be an integer in [0..${frameNode.segments.length - 1}], got "${kv.member}"`);
      }
      const endRaw = unquoteStr(kv.end).toLowerCase();
      if (endRaw !== 'start' && endRaw !== 'end') {
        throw new Error(`Invalid weld_bead end "${kv.end}" (expected start | end)`);
      }
      on = { member, end: endRaw };
    } else if (hasGusset) {
      if (kv.inner !== undefined) throw new Error('weld_bead inner= is only valid on member endpoint beads');
      const gussetId = unquoteStr(kv.gusset);
      const gussetRec = localBodies.get(gussetId);
      if (!gussetRec || gussetRec.consumed) throw new Error(`Unknown gusset "${gussetId}" in weld_bead`);
      const gussetNode = ctx.nodes[gussetRec.rootIdx];
      if (!gussetNode || gussetNode.kind !== 'gusset') {
        throw new Error(`weld_bead gusset "${gussetId}" must be a gusset body`);
      }
      if (gussetNode.frame !== target.rootIdx) {
        throw new Error(`weld_bead gusset "${gussetId}" does not belong to frame "${frameId}"`);
      }
      if (gussetRec.nodeIdx !== gussetRec.rootIdx) {
        throw new Error(`weld_bead cannot attach to separately transformed gusset "${gussetId}"`);
      }
      on = { gusset: gussetRec.rootIdx };
    } else {
      if (kv.inner !== undefined) throw new Error('weld_bead inner= is only valid on member endpoint beads');
      const capId = unquoteStr(kv.cap);
      const capRec = localBodies.get(capId);
      if (!capRec || capRec.consumed) throw new Error(`Unknown end_cap "${capId}" in weld_bead`);
      const capNode = ctx.nodes[capRec.rootIdx];
      if (!capNode || capNode.kind !== 'end-cap') {
        throw new Error(`weld_bead cap "${capId}" must be an end_cap body`);
      }
      if (capNode.frame !== target.rootIdx) {
        throw new Error(`weld_bead cap "${capId}" does not belong to frame "${frameId}"`);
      }
      throw new Error('[BEAD_KIND] weld_bead on cap is not supported: an end cap sits flush with its member outline and uses a corner/butt weld, not a fillet');
    }
    const wIdx = ctx.pushNode({
      kind: 'weld-bead',
      frame: target.rootIdx,
      on,
      leg,
      ...(inner ? { inner: true } : {}),
    });
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: wIdx, rootIdx: wIdx, color: look.color, material: look.material });
    return true;
  }

  return false;
}
