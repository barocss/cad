import type { FrameCorners, MemberSection, ModelNode } from '@barocss/cad-model/doc';
import {
  assertAllowedKvKeys,
  evalLengthExpr,
  evalScalarExpr,
  parseAngleVec3,
  parseIdent,
  parseKvArgs,
  parseStrictBool,
  parseVec3,
  splitTopLevelCommas,
} from './parseHelpers.js';
import type { BodyRecord, GeometryScopeSpec, SliceEvaluatorContext } from './types.js';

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
 * Emits BaroCAD Wave-5B structural frame statements backed by `@barocss/cad-frames` native nodes:
 * `frame`, `gusset`, and `end_cap`.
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

  return false;
}
