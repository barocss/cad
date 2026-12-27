import type { DocPlane, ModelNode } from '@barocss/cad-model/doc';
import {
  assertAllowedKvKeys,
  cross3,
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
} from './parseHelpers.js';
import { parsePipePathPoints3D } from './pathAndSweepBuilders.js';
import { buildFilletedOpenPathLoopNode } from './sketchBuilders.js';
import type { BodyRecord, GeometryScopeSpec, SketchRecord, SliceEvaluatorContext } from './types.js';

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

const VALID_SURFACE_EXTRUDE_KEYS: ReadonlySet<string> = new Set([
  'depth', 'h', 'height', 'symmetric', 'draft', 'flip', 'at', 'rot', 'color', 'material',
]);
const VALID_SURFACE_REVOLVE_KEYS: ReadonlySet<string> = new Set([
  'axis', 'angle', 'symmetric', 'flip', 'at', 'rot', 'color', 'material',
]);
const VALID_SURFACE_LOFT_KEYS: ReadonlySet<string> = new Set([
  'smooth', 'closed', 'at', 'rot', 'color', 'material',
]);
const VALID_SURFACE_SWEEP_KEYS: ReadonlySet<string> = new Set([
  'profile', 'path', 'orientation', 'twist', 'scale', 'at', 'rot', 'color', 'material',
]);
const VALID_THICKEN_KEYS: ReadonlySet<string> = new Set([
  't', 'thickness', 'dir', 'side', 'as', 'color', 'material',
]);
const VALID_CAP_KEYS: ReadonlySet<string> = new Set([
  'mode', 'as', 'color', 'material',
]);
const VALID_SURFACE_PATCH_KEYS: ReadonlySet<string> = new Set([
  'continuity', 'bulge', 'at', 'rot', 'color', 'material',
]);
const VALID_SUBD_BOX_KEYS: ReadonlySet<string> = new Set([
  'size', 'divs', 'level', 'steps', 'at', 'rot', 'color', 'material',
]);

function splitTrailingAsClause(targetId: string, restRaw: string): { aliasId: string; rest: string } {
  let rest = restRaw.trim();
  const asTrailing = rest.match(/(?:^|\s+)as\s+([A-Za-z_][A-Za-z0-9_]*)\s*$/i);
  if (asTrailing && asTrailing.index !== undefined) {
    rest = rest.slice(0, asTrailing.index).trim();
    return { aliasId: asTrailing[1], rest };
  }
  return { aliasId: targetId, rest };
}

function parseOptionalAsId(
  kv: Record<string, string>,
  fallbackAlias: string,
  targetId: string,
  localBodies: ReadonlyMap<string, BodyRecord>,
): string {
  if (kv.as !== undefined && fallbackAlias !== targetId) {
    throw new Error('Specify alias either with trailing "as <id>" or "as=<id>", not both');
  }
  const rawAs = kv.as !== undefined ? (parseQuotedString(kv.as) ?? kv.as).trim() : fallbackAlias;
  if (!IDENT_RE.test(rawAs)) throw new Error(`Invalid alias identifier "${rawAs}"`);
  if (rawAs !== targetId && localBodies.has(rawAs)) {
    throw new Error(`Duplicate body identifier "${rawAs}" in the same scope`);
  }
  return rawAs;
}

function resolveSurfaceRevolveAxis(
  axisRaw: string | undefined,
  sk: SketchRecord,
): 'x' | 'y' {
  if (axisRaw === undefined) return 'y';
  const cleaned = axisRaw.replace(/^["']|["']$/g, '').trim().toLowerCase();
  if (cleaned === 'x' || cleaned === 'y') return cleaned;
  if (cleaned === 'z') {
    const yAxis = cross3(sk.plane.normal, sk.plane.xAxis);
    const dx = dot3([0, 0, 1], sk.plane.xAxis);
    const dy = dot3([0, 0, 1], yAxis);
    if (Math.abs(dy) >= 1 - 1e-6) return 'y';
    if (Math.abs(dx) >= 1 - 1e-6) return 'x';
    throw new Error(
      `Invalid surface_revolve axis "z" on ${sk.planeName} sketch (world Z axis does not align with sketch x or y axis; expected x | y)`,
    );
  }
  throw new Error(`Invalid surface_revolve axis "${axisRaw}" (expected x | y | z)`);
}

function parseStrictIntInRange(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  fallback: number,
  min: number,
  max: number,
  label: string,
): number {
  if (raw === undefined) return fallback;
  const val = evalScalarExpr(raw, env, label);
  if (!Number.isFinite(val) || !Number.isInteger(val) || val < min || val > max) {
    throw new Error(`${label} must be an integer in [${min}..${max}], got "${raw}"`);
  }
  return val;
}

function buildCenteredSubdBoxCage(
  w: number,
  d: number,
  h: number,
  divs: number,
): { positions: number[]; faces: number[][] } {
  const indexMap = new Map<string, number>();
  const positions: number[] = [];
  const faces: number[][] = [];
  const vertex = (p: readonly [number, number, number]): number => {
    const key = `${p[0]},${p[1]},${p[2]}`;
    let idx = indexMap.get(key);
    if (idx === undefined) {
      idx = positions.length / 3;
      indexMap.set(key, idx);
      positions.push(
        -w / 2 + (p[0] * w) / divs,
        -d / 2 + (p[1] * d) / divs,
        -h / 2 + (p[2] * h) / divs,
      );
    }
    return idx;
  };
  for (const a of [0, 1, 2]) {
    for (const s of [0, divs]) {
      const [b, c] = s ? [(a + 1) % 3, (a + 2) % 3] : [(a + 2) % 3, (a + 1) % 3];
      for (let i = 0; i < divs; i++) {
        for (let j = 0; j < divs; j++) {
          const pt = (u: number, v: number): number => {
            const q: [number, number, number] = [0, 0, 0];
            q[a] = s;
            q[b] = u;
            q[c] = v;
            return vertex(q);
          };
          faces.push([pt(i, j), pt(i + 1, j), pt(i + 1, j + 1), pt(i, j + 1)]);
        }
      }
    }
  }
  return { positions, faces };
}

function resolveModifierAppearance(
  kv: Record<string, string>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  target: BodyRecord,
): { color?: string; material?: BodyRecord['material'] } {
  if (kv.color !== undefined || kv.material !== undefined) {
    return ctx.resolveAppearance(kv, scope);
  }
  return { color: target.color, material: target.material };
}

function commitSurfaceModifier(
  localBodies: Map<string, BodyRecord>,
  targetId: string,
  aliasId: string,
  target: BodyRecord,
  newNodeIdx: number,
  look: { color?: string; material?: BodyRecord['material'] },
): void {
  if (aliasId === targetId) {
    localBodies.set(targetId, {
      ...target,
      nodeIdx: newNodeIdx,
      color: look.color,
      material: look.material,
      loftMeta: undefined,
    });
  } else {
    target.consumed = true;
    localBodies.set(aliasId, {
      ...target,
      nodeIdx: newNodeIdx,
      rootIdx: newNodeIdx,
      consumed: false,
      color: look.color,
      material: look.material,
      loftMeta: undefined,
    });
  }
}

function buildPositiveSizeVec3(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  label: string,
): [number, number, number] {
  if (!raw) throw new Error(`${label} requires size=[w, d, h]`);
  const vec = parseVec3(raw, env, [0, 0, 0], 'length', `${label} size`);
  if (!vec.every((v) => Number.isFinite(v) && v > 0)) {
    throw new Error(`${label} size must have 3 positive finite lengths, got "${raw}"`);
  }
  return vec;
}

/**
 * Emits BaroCAD Wave-5A advanced surface & SubD statements using native `@barocss/cad-model` nodes:
 * `surface_extrude`, `surface_revolve`, `surface_loft`, `thicken`, `cap`, `surface_patch`, `subd_box`.
 */
export function tryEmitSurfaceOrSubdStatement(
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  sketches: ReadonlyMap<string, SketchRecord>,
  failedSketches: ReadonlySet<string>,
): boolean {
  // 1. surface_extrude <id> from <sketchId> depth=<e> [symmetric=true] [draft=<deg>] [flip=true] [at=...] [rot=...] [color=...] [material=...]
  if (/^surface_extrude\b/i.test(text)) {
    const m = text.match(/^surface_extrude\s+([A-Za-z_][A-Za-z0-9_]*)\s+from\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
    if (!m) {
      throw new Error('surface_extrude requires syntax: surface_extrude <id> from <sketchId> depth=<e> [symmetric=true]');
    }
    const [, id, sketchId, rest] = m;
    if (localBodies.has(id)) {
      throw new Error(`Duplicate body identifier "${id}" in the same scope`);
    }
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SURFACE_EXTRUDE_KEYS, 'surface_extrude');
    if (kv.depth !== undefined && (kv.h !== undefined || kv.height !== undefined)) {
      throw new Error('surface_extrude: specify depth or h/height, not both');
    }
    const depthRaw = kv.depth ?? kv.h ?? kv.height;
    if (depthRaw === undefined) throw new Error('surface_extrude requires depth=<mm>');
    const depth = evalLengthExpr(depthRaw, env, 'surface_extrude depth');
    if (!Number.isFinite(depth) || depth <= 0) {
      throw new Error('surface_extrude requires positive finite depth');
    }
    const symmetric = parseStrictBool(kv.symmetric, 'symmetric', false);
    const flip = parseStrictBool(kv.flip, 'flip', false);
    const draft = kv.draft !== undefined ? evalAngleExpr(kv.draft, env, 'surface_extrude draft') : 0;
    if (!Number.isFinite(draft) || draft < -45 || draft > 45) {
      throw new Error(`surface_extrude draft must be in [-45..45] degrees, got "${kv.draft}"`);
    }
    const sk = sketches.get(sketchId);
    if (!sk) {
      if (failedSketches.has(sketchId)) return true;
      throw new Error(`Unknown sketch "${sketchId}" in surface_extrude`);
    }
    const skIdx = ctx.pushNode(sk.profileNode);
    const surfNode: Extract<ModelNode, { kind: 'surface-extrude' }> = {
      kind: 'surface-extrude',
      version: 1,
      sketch: skIdx,
      distance: depth,
      ...(symmetric ? { direction: 'symmetric' } : {}),
      ...(Math.abs(draft) > 1e-6 ? { draftAngle: draft } : {}),
      ...(flip ? { flip: true } : {}),
    };
    const surfIdx = ctx.pushNode(surfNode);
    const finalIdx = ctx.applyTransforms(
      surfIdx,
      parseAngleVec3(kv.rot, env, [0, 0, 0], 'surface_extrude rot'),
      parseVec3(kv.at, env, [0, 0, 0], 'length', 'surface_extrude at'),
    );
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: finalIdx, rootIdx: surfIdx, color: look.color, material: look.material });
    return true;
  }

  // 2. surface_revolve <id> from <sketchId> [axis=x|y|z] [angle=<deg>] [symmetric=true] [flip=true] [at=...] [rot=...] [color=...] [material=...]
  if (/^surface_revolve\b/i.test(text)) {
    const m = text.match(/^surface_revolve\s+([A-Za-z_][A-Za-z0-9_]*)\s+from\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
    if (!m) {
      throw new Error('surface_revolve requires syntax: surface_revolve <id> from <sketchId> [axis=x|y|z] [angle=<deg>]');
    }
    const [, id, sketchId, rest] = m;
    if (localBodies.has(id)) {
      throw new Error(`Duplicate body identifier "${id}" in the same scope`);
    }
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SURFACE_REVOLVE_KEYS, 'surface_revolve');
    const angle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'surface_revolve angle') : 360;
    if (!Number.isFinite(angle) || angle <= 0 || angle > 360) {
      throw new Error(`surface_revolve angle must be in (0, 360] degrees, got "${kv.angle}"`);
    }
    const symmetric = parseStrictBool(kv.symmetric, 'symmetric', false);
    const flip = parseStrictBool(kv.flip, 'flip', false);
    const sk = sketches.get(sketchId);
    if (!sk) {
      if (failedSketches.has(sketchId)) return true;
      throw new Error(`Unknown sketch "${sketchId}" in surface_revolve`);
    }
    const revAxis = resolveSurfaceRevolveAxis(kv.axis, sk);
    const skIdx = ctx.pushNode(sk.profileNode);
    const revNode: Extract<ModelNode, { kind: 'surface-revolve' }> = {
      kind: 'surface-revolve',
      version: 1,
      sketch: skIdx,
      axis: { origin: [0, 0], direction: revAxis },
      angle,
      ...(symmetric ? { direction: 'symmetric' } : {}),
      ...(flip ? { flip: true } : {}),
    };
    const revIdx = ctx.pushNode(revNode);
    const finalIdx = ctx.applyTransforms(
      revIdx,
      parseAngleVec3(kv.rot, env, [0, 0, 0], 'surface_revolve rot'),
      parseVec3(kv.at, env, [0, 0, 0], 'length', 'surface_revolve at'),
    );
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: finalIdx, rootIdx: revIdx, color: look.color, material: look.material });
    return true;
  }

  // 3. surface_loft <id> from [<s1>, <s2>, ...] [smooth=true] [closed=true] [at=...] [rot=...] [color=...] [material=...]
  if (/^surface_loft\b/i.test(text)) {
    const m = text.match(/^surface_loft\s+([A-Za-z_][A-Za-z0-9_]*)\s+from\s+\[([^\]]+)\](.*)$/i);
    if (!m) {
      throw new Error('surface_loft requires syntax: surface_loft <id> from [<s1>, <s2>, ...] [smooth=true]');
    }
    const [, id, listRaw, rest] = m;
    if (localBodies.has(id)) {
      throw new Error(`Duplicate body identifier "${id}" in the same scope`);
    }
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SURFACE_LOFT_KEYS, 'surface_loft');
    const smooth = parseStrictBool(kv.smooth, 'smooth', false);
    const closed = parseStrictBool(kv.closed, 'closed', false);
    const sketchIds = listRaw
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (sketchIds.length < 2) {
      throw new Error('surface_loft requires at least 2 sketch IDs');
    }
    if (closed && sketchIds.length < 3) {
      throw new Error('surface_loft closed=true requires at least 3 sketch IDs');
    }
    const seen = new Set<string>();
    for (const sid of sketchIds) {
      if (!IDENT_RE.test(sid)) {
        throw new Error(`Invalid identifier "${sid}" in surface_loft (expected [A-Za-z_][A-Za-z0-9_]*)`);
      }
      if (seen.has(sid)) {
        throw new Error(`Duplicate sketch "${sid}" in surface_loft sections`);
      }
      seen.add(sid);
    }
    if (sketchIds.some((sid) => !sketches.has(sid) && failedSketches.has(sid))) {
      return true;
    }
    const records = sketchIds.map((sid) => {
      const rec = sketches.get(sid);
      if (!rec) throw new Error(`Unknown sketch "${sid}" in surface_loft`);
      return rec;
    });
    const skIndices = records.map((rec) => ctx.pushNode(rec.profileNode));
    const loftNode: Extract<ModelNode, { kind: 'surface-loft' }> = {
      kind: 'surface-loft',
      version: 1,
      sections: skIndices,
      ...(smooth ? { smooth: true } : {}),
      ...(closed ? { closed: true } : {}),
    };
    const loftIdx = ctx.pushNode(loftNode);
    const finalIdx = ctx.applyTransforms(
      loftIdx,
      parseAngleVec3(kv.rot, env, [0, 0, 0], 'surface_loft rot'),
      parseVec3(kv.at, env, [0, 0, 0], 'length', 'surface_loft at'),
    );
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: finalIdx, rootIdx: loftIdx, color: look.color, material: look.material });
    return true;
  }

  // 3b. surface_sweep <id> profile=<sketchId> path=<pathSketchId | [[x,y,z], ...]> [orientation=perpendicular|parallel] [twist=<deg>] [scale=<factor>] [at=...] [rot=...] [color=...] [material=...]
  if (/^surface_sweep\b/i.test(text)) {
    const m = text.match(/^surface_sweep\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
    if (!m) {
      throw new Error('surface_sweep requires syntax: surface_sweep <id> profile=<sketchId> path=<pathSketchId|[[x,y,z],...]> [twist=<deg>] [scale=<factor>]');
    }
    const [, id, rest] = m;
    if (localBodies.has(id)) {
      throw new Error(`Duplicate body identifier "${id}" in the same scope`);
    }
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SURFACE_SWEEP_KEYS, 'surface_sweep');
    const profileId = parseIdent(kv.profile);
    if (!profileId) {
      throw new Error('surface_sweep requires profile=<sketchId>');
    }
    if (kv.path === undefined) {
      throw new Error('surface_sweep requires path=<pathSketchId|[[x,y,z],...]>');
    }
    const orientationRaw = (parseIdent(kv.orientation) ?? (kv.orientation ?? 'perpendicular')).toLowerCase();
    if (orientationRaw !== 'perpendicular' && orientationRaw !== 'parallel') {
      throw new Error(`Invalid surface_sweep orientation "${kv.orientation}" (expected perpendicular | parallel)`);
    }
    const twist = kv.twist !== undefined ? evalAngleExpr(kv.twist, env, 'surface_sweep twist') : 0;
    if (!Number.isFinite(twist) || Math.abs(twist) > 720) {
      throw new Error(`surface_sweep twist must be a finite angle in [-720..720] degrees, got "${kv.twist}"`);
    }
    const scaleVal = kv.scale !== undefined ? evalScalarExpr(kv.scale, env, 'surface_sweep scale') : 1;
    if (!Number.isFinite(scaleVal) || scaleVal < 0.05 || scaleVal > 20) {
      throw new Error(`surface_sweep scale must be a finite factor in [0.05..20], got "${kv.scale}"`);
    }
    const profileSk = sketches.get(profileId);
    if (!profileSk) {
      if (failedSketches.has(profileId)) return true;
      throw new Error(`Unknown profile sketch "${profileId}" in surface_sweep`);
    }
    let pathNode: Extract<ModelNode, { kind: 'sketch' }>;
    const pathTrim = kv.path.trim();
    if (pathTrim.startsWith('[')) {
      const pts3 = parsePipePathPoints3D(pathTrim, env, false);
      const spanZ = Math.max(...pts3.map((p) => p[2])) - Math.min(...pts3.map((p) => p[2]));
      const spanY = Math.max(...pts3.map((p) => p[1])) - Math.min(...pts3.map((p) => p[1]));
      const spanX = Math.max(...pts3.map((p) => p[0])) - Math.min(...pts3.map((p) => p[0]));
      let plane: DocPlane;
      let pts2: [number, number][];
      if (spanZ <= 1e-6) {
        plane = { origin: [0, 0, pts3[0][2]], normal: [0, 0, 1], xAxis: [1, 0, 0] };
        pts2 = pts3.map(([x, y]) => [x, y]);
      } else if (spanY <= 1e-6) {
        plane = { origin: [0, pts3[0][1], 0], normal: [0, -1, 0], xAxis: [1, 0, 0] };
        pts2 = pts3.map(([x, , z]) => [x, z]);
      } else if (spanX <= 1e-6) {
        plane = { origin: [pts3[0][0], 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] };
        pts2 = pts3.map(([, y, z]) => [y, z]);
      } else {
        throw new Error(
          'surface_sweep inline path must lie on a plane parallel to xy, xz, or yz (or reference a sketch)',
        );
      }
      pathNode = {
        kind: 'sketch',
        profile: 'polygon',
        closed: false,
        plane,
        points: pts2,
      };
    } else {
      const pathId = parseIdent(pathTrim);
      if (!pathId) {
        throw new Error(`Invalid surface_sweep path "${kv.path}" (expected sketch identifier or [[x,y,z],...])`);
      }
      if (pathId === profileId) {
        throw new Error('surface_sweep profile and path must be different sketches');
      }
      const pathSk = sketches.get(pathId);
      if (!pathSk) {
        if (failedSketches.has(pathId)) return true;
        throw new Error(`Unknown path sketch "${pathId}" in surface_sweep`);
      }
      if (pathSk.splineSweepPath && pathSk.profileNode.profile === 'loop') {
        const curves = pathSk.profileNode.segments.map((seg) => {
          if (seg.kind !== 'nurbs') {
            throw new Error(`surface_sweep open spline "${pathId}" contains non-NURBS segment "${seg.kind}"`);
          }
          return {
            degree: seg.degree,
            knots: [...seg.knots],
            controlPoints: seg.controlPoints.map(([x, y]) => [Number(x), Number(y), 0] as [number, number, number]),
            weights: seg.weights ? [...seg.weights] : seg.controlPoints.map(() => 1),
          };
        });
        pathNode = {
          kind: 'sketch',
          profile: 'curve',
          closed: false,
          plane: pathSk.plane,
          curves,
        };
      } else if (pathSk.pathCornerR !== undefined && pathSk.profileNode.profile === 'polygon') {
        const pts2 = pathSk.profileNode.points.map(([x, y]) => [Number(x), Number(y)] as [number, number]);
        pathNode = buildFilletedOpenPathLoopNode(pts2, pathSk.pathCornerR, pathSk.plane);
      } else {
        pathNode = pathSk.profileNode;
      }
    }
    const profIdx = ctx.pushNode(profileSk.profileNode);
    const pathIdx = ctx.pushNode(pathNode);
    const sweepNode: Extract<ModelNode, { kind: 'surface-sweep' }> = {
      kind: 'surface-sweep',
      version: 1,
      profile: profIdx,
      path: pathIdx,
      ...(orientationRaw !== 'perpendicular' ? { orientation: orientationRaw } : {}),
      ...(Math.abs(twist) > 1e-6 ? { twistAngle: twist } : {}),
      ...(Math.abs(scaleVal - 1) > 1e-6 ? { endScale: scaleVal } : {}),
    };
    const sweepIdx = ctx.pushNode(sweepNode);
    const finalIdx = ctx.applyTransforms(
      sweepIdx,
      parseAngleVec3(kv.rot, env, [0, 0, 0], 'surface_sweep rot'),
      parseVec3(kv.at, env, [0, 0, 0], 'length', 'surface_sweep at'),
    );
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: finalIdx, rootIdx: sweepIdx, color: look.color, material: look.material });
    return true;
  }

  // 4. thicken <targetId> t=<e> [dir=both|out|in|normal|reverse|positive|negative] [as <id>] [color=...] [material=...]
  if (/^thicken\b/i.test(text)) {
    const m = text.match(/^thicken\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
    if (!m) {
      throw new Error('thicken requires syntax: thicken <targetId> t=<e> [dir=both|out|in] [as <id>]');
    }
    const [, targetId, restRaw] = m;
    const target = localBodies.get(targetId);
    if (!target || target.consumed) throw new Error(`Unknown body "${targetId}" in thicken`);
    const { aliasId: trailingAlias, rest } = splitTrailingAsClause(targetId, restRaw);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_THICKEN_KEYS, 'thicken');
    const aliasId = parseOptionalAsId(kv, trailingAlias, targetId, localBodies);
    if (kv.t !== undefined && kv.thickness !== undefined) {
      throw new Error('thicken: specify t or thickness, not both');
    }
    if (kv.dir !== undefined && kv.side !== undefined) {
      throw new Error('thicken: specify dir or side, not both');
    }
    const tRaw = kv.t ?? kv.thickness;
    if (tRaw === undefined) throw new Error('thicken requires t=<mm>');
    const thickness = evalLengthExpr(tRaw, env, 'thicken t');
    if (!Number.isFinite(thickness) || thickness <= 0) {
      throw new Error('thicken requires positive finite thickness t');
    }
    const dirRaw = (parseIdent(kv.dir ?? kv.side) ?? (kv.dir ?? kv.side ?? 'normal')).toLowerCase();
    let side: 'normal' | 'reverse' | 'both';
    if (dirRaw === 'both') side = 'both';
    else if (dirRaw === 'out' || dirRaw === 'normal' || dirRaw === 'positive') side = 'normal';
    else if (dirRaw === 'in' || dirRaw === 'reverse' || dirRaw === 'negative') side = 'reverse';
    else {
      throw new Error(`Invalid thicken dir "${kv.dir ?? kv.side}" (expected both | out | in | normal | reverse | positive | negative)`);
    }
    const thickenIdx = ctx.pushNode({
      kind: 'thicken',
      name: aliasId,
      parent: { node: target.nodeIdx, side: 'solid' },
      thickness,
      ...(side !== 'normal' ? { side } : {}),
    });
    const look = resolveModifierAppearance(kv, scope, ctx, target);
    commitSurfaceModifier(localBodies, targetId, aliasId, target, thickenIdx, look);
    return true;
  }

  // 5. cap <targetId> [mode=solid|sheet] [as <id>] [color=...] [material=...]
  if (/^cap\b/i.test(text)) {
    const m = text.match(/^cap\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
    if (!m) {
      throw new Error('cap requires syntax: cap <targetId> [mode=solid|sheet] [as <id>]');
    }
    const [, targetId, restRaw] = m;
    const target = localBodies.get(targetId);
    if (!target || target.consumed) throw new Error(`Unknown body "${targetId}" in cap`);
    const { aliasId: trailingAlias, rest } = splitTrailingAsClause(targetId, restRaw);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_CAP_KEYS, 'cap');
    const aliasId = parseOptionalAsId(kv, trailingAlias, targetId, localBodies);
    const modeRaw = (parseIdent(kv.mode) ?? (kv.mode ?? 'solid')).toLowerCase();
    if (modeRaw !== 'solid' && modeRaw !== 'sheet') {
      throw new Error(`Invalid cap mode "${kv.mode}" (expected solid | sheet)`);
    }
    const capIdx = ctx.pushNode({
      kind: 'cap-surface',
      version: 1,
      parent: { node: target.nodeIdx, side: 'solid' },
      ...(modeRaw !== 'solid' ? { mode: modeRaw } : {}),
    });
    const look = resolveModifierAppearance(kv, scope, ctx, target);
    commitSurfaceModifier(localBodies, targetId, aliasId, target, capIdx, look);
    return true;
  }

  // 6. surface_patch <id> from <sketchId> [continuity=C0|G1] [bulge=<e>] [at=...] [rot=...] [color=...] [material=...]
  if (/^surface_patch\b/i.test(text)) {
    const m = text.match(/^surface_patch\s+([A-Za-z_][A-Za-z0-9_]*)\s+from\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
    if (!m) {
      throw new Error('surface_patch requires syntax: surface_patch <id> from <sketchId> [continuity=C0|G1] [bulge=<e>]');
    }
    const [, id, sketchId, rest] = m;
    if (localBodies.has(id)) {
      throw new Error(`Duplicate body identifier "${id}" in the same scope`);
    }
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SURFACE_PATCH_KEYS, 'surface_patch');
    const contRaw = (parseIdent(kv.continuity) ?? (kv.continuity ?? 'C0')).toUpperCase();
    if (contRaw !== 'C0' && contRaw !== 'G1') {
      throw new Error(`Invalid surface_patch continuity "${kv.continuity}" (expected C0 | G1)`);
    }
    const bulge = kv.bulge !== undefined ? evalScalarExpr(kv.bulge, env, 'surface_patch bulge') : undefined;
    if (bulge !== undefined && !Number.isFinite(bulge)) {
      throw new Error(`surface_patch bulge must be finite, got "${kv.bulge}"`);
    }
    const sk = sketches.get(sketchId);
    if (!sk) {
      if (failedSketches.has(sketchId)) return true;
      throw new Error(`Unknown sketch "${sketchId}" in surface_patch`);
    }
    if (sk.isPath) {
      throw new Error(`surface_patch sketch "${sketchId}" must be a closed sketch, not an open path`);
    }
    const skIdx = ctx.pushNode(sk.profileNode);
    const patchIdx = ctx.pushNode({
      kind: 'surface-patch',
      version: 1,
      sketch: skIdx,
      continuity: contRaw,
      ...(bulge !== undefined ? { bulge } : {}),
    });
    const finalIdx = ctx.applyTransforms(
      patchIdx,
      parseAngleVec3(kv.rot, env, [0, 0, 0], 'surface_patch rot'),
      parseVec3(kv.at, env, [0, 0, 0], 'length', 'surface_patch at'),
    );
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: finalIdx, rootIdx: patchIdx, color: look.color, material: look.material });
    return true;
  }

  // 7. subd_box <id> size=[w,d,h] [divs=<1..6>] [level=<1..3>] [at=...] [rot=...] [color=...] [material=...]
  if (/^subd_box\b/i.test(text)) {
    const m = text.match(/^subd_box\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
    if (!m) {
      throw new Error('subd_box requires syntax: subd_box <id> size=[w,d,h] [divs=<1..6>] [level=<1..3>]');
    }
    const [, id, rest] = m;
    if (localBodies.has(id)) {
      throw new Error(`Duplicate body identifier "${id}" in the same scope`);
    }
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SUBD_BOX_KEYS, 'subd_box');
    const [w, d, h] = buildPositiveSizeVec3(kv.size, env, 'subd_box');
    const divs = parseStrictIntInRange(kv.divs, env, 1, 1, 6, 'subd_box divs');
    if (kv.level !== undefined && kv.steps !== undefined) {
      throw new Error('subd_box: specify level or steps, not both');
    }
    const levelRaw = kv.level ?? kv.steps;
    const level = levelRaw !== undefined ? evalScalarExpr(levelRaw, env, 'subd_box level') : 1;
    if (!Number.isFinite(level) || !Number.isInteger(level) || level < 1 || level > 3) {
      throw new Error(
        `subd_box level must be 1, 2, or 3, got "${levelRaw}"`,
      );
    }
    const cage = buildCenteredSubdBoxCage(w, d, h, divs);
    const subdNode: Extract<ModelNode, { kind: 'subd' }> = {
      kind: 'subd',
      name: id,
      cage,
      steps: level as 1 | 2 | 3,
    };
    const subdIdx = ctx.pushNode(subdNode);
    const finalIdx = ctx.applyTransforms(
      subdIdx,
      parseAngleVec3(kv.rot, env, [0, 0, 0], 'subd_box rot'),
      parseVec3(kv.at, env, [0, 0, 0], 'length', 'subd_box at'),
    );
    const look = ctx.resolveAppearance(kv, scope);
    localBodies.set(id, { nodeIdx: finalIdx, rootIdx: subdIdx, color: look.color, material: look.material });
    return true;
  }

  return false;
}

export type { DocPlane };
