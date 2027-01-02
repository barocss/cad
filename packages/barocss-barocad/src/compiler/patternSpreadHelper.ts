import { reduceBalancedUnion, parseOptNonNegLen, parsePosLen, parseIntInRange } from './builderSharedHelpers.js';
import type { BodyRef, ModelNode } from '@barocss/cad-model/doc';
import { evaluateBarocadValue } from '../expr.js';
import { resolveAlias, splitTargetAndAlias } from './directShapingBuilders.js';
import {
  assertAllowedKvKeys,
  evalLengthExpr,
  evalScalarExpr,
  parseIdent,
  parseKvArgs,
  splitTopLevelCommas,
} from './parseHelpers.js';
import type { BodyRecord, SliceEvaluatorContext } from './types.js';

const VALID_FILL_FP_KEYS = new Set([
  'region', 'holes', 'anchor', 'spacing', 'count', 'spacing2', 'count2', 'margin', 'stagger', 'source', 'as',
]);
const MAX_STAGGER_POINTS = 128;
const MAX_REPEAT_POINTS = 512;

export type SpreadRegionSpec =
  | { readonly kind: 'polygon'; readonly points: [number, number][] }
  | { readonly kind: 'rect'; readonly cx: number; readonly cy: number; readonly w: number; readonly h: number; readonly points: [number, number][] }
  | { readonly kind: 'circle'; readonly cx: number; readonly cy: number; readonly r: number; readonly points: [number, number][] }
  | { readonly kind: 'slot'; readonly cx: number; readonly cy: number; readonly w: number; readonly h: number; readonly points: [number, number][] };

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

function parsePoint2Array(raw: string, env: Readonly<Record<string, number>>, label: string): [number, number][] {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) throw new Error(`Invalid ${label} "${raw}" (expected [[x,y], ...])`);
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) throw new Error(`${label} must contain 3 to 16 points`);
  const items = splitTopLevelCommas(inner);
  if (items.length < 3 || items.length > 16) throw new Error(`${label} must contain 3 to 16 points`);
  return items.map((item) => parsePoint2(item, env, `${label} point`));
}

function buildCirclePoly(cx: number, cy: number, r: number, sides = 12): [number, number][] {
  return Array.from({ length: sides }, (_, i) => {
    const a = (i / sides) * Math.PI * 2;
    return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
  });
}

function buildSlotPoly(cx: number, cy: number, w: number, h: number): [number, number][] {
  const horiz = w >= h;
  const r = (horiz ? h : w) * 0.5;
  const halfStraight = Math.max(0, (horiz ? w - h : h - w) * 0.5);
  const arcSteps = 5;
  const pts: [number, number][] = [];
  if (horiz) {
    for (let i = 0; i <= arcSteps; i++) {
      const a = -Math.PI / 2 + (i / arcSteps) * Math.PI;
      pts.push([cx + halfStraight + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    for (let i = 0; i <= arcSteps; i++) {
      const a = Math.PI / 2 + (i / arcSteps) * Math.PI;
      pts.push([cx - halfStraight + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
  } else {
    for (let i = 0; i <= arcSteps; i++) {
      const a = (i / arcSteps) * Math.PI;
      pts.push([cx + Math.cos(a) * r, cy + halfStraight + Math.sin(a) * r]);
    }
    for (let i = 0; i <= arcSteps; i++) {
      const a = Math.PI + (i / arcSteps) * Math.PI;
      pts.push([cx + Math.cos(a) * r, cy - halfStraight + Math.sin(a) * r]);
    }
  }
  return pts;
}

/**
 * Parses `fill_feature_pattern region=` supporting `[[x,y], ...]`, `polygon([[x,y], ...])`,
 * `rect(w, h[, cx, cy])`, `circle(r[, cx, cy])`, and `slot(w, h[, cx, cy])` (#6079).
 */
export function parseSpreadRegionSpec(
  raw: string,
  env: Readonly<Record<string, number>>,
  label: string,
): SpreadRegionSpec {
  const trimmed = raw.trim();
  const shapeMatch = trimmed.match(/^(rect|circle|slot|polygon)\s*\(([\s\S]*)\)$/i);
  if (!shapeMatch) {
    return { kind: 'polygon', points: parsePoint2Array(trimmed, env, label) };
  }
  const kind = shapeMatch[1].toLowerCase();
  const body = shapeMatch[2].trim();
  if (kind === 'polygon') {
    return { kind: 'polygon', points: parsePoint2Array(body, env, label) };
  }
  const args = splitTopLevelCommas(body).map((s) => s.trim()).filter(Boolean);
  if (kind === 'circle') {
    if (args.length !== 1 && args.length !== 3) {
      throw new Error(`Invalid ${label} "${raw}" (expected circle(r) or circle(r, cx, cy))`);
    }
    const r = parsePosLen(args[0], env, `${label} r`);
    const cx = args.length === 3 ? evalLengthExpr(args[1], env, `${label} cx`) : 0;
    const cy = args.length === 3 ? evalLengthExpr(args[2], env, `${label} cy`) : 0;
    if (!Number.isFinite(cx) || !Number.isFinite(cy)) throw new Error(`Invalid ${label} "${raw}" (expected finite center)`);
    return { kind: 'circle', cx, cy, r, points: buildCirclePoly(cx, cy, r, 12) };
  }
  if (args.length !== 2 && args.length !== 4) {
    throw new Error(`Invalid ${label} "${raw}" (expected ${kind}(w, h) or ${kind}(w, h, cx, cy))`);
  }
  const w = parsePosLen(args[0], env, `${label} w`);
  const h = parsePosLen(args[1], env, `${label} h`);
  const cx = args.length === 4 ? evalLengthExpr(args[2], env, `${label} cx`) : 0;
  const cy = args.length === 4 ? evalLengthExpr(args[3], env, `${label} cy`) : 0;
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) throw new Error(`Invalid ${label} "${raw}" (expected finite center)`);
  if (kind === 'rect') {
    const hw = w * 0.5, hh = h * 0.5;
    return {
      kind: 'rect',
      cx,
      cy,
      w,
      h,
      points: [[cx - hw, cy - hh], [cx + hw, cy - hh], [cx + hw, cy + hh], [cx - hw, cy + hh]],
    };
  }
  return { kind: 'slot', cx, cy, w, h, points: buildSlotPoly(cx, cy, w, h) };
}

function pointSegDist2D(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const vx = bx - ax, vy = by - ay;
  const len2 = vx * vx + vy * vy;
  if (len2 <= 1e-18) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / len2));
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

function pointInPoly2D(px: number, py: number, poly: readonly (readonly [number, number])[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (pointSegDist2D(px, py, xi, yi, xj, yj) <= 1e-7) return true;
    const intersect = (yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function minEdgeDist2D(px: number, py: number, poly: readonly (readonly [number, number])[]): number {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const d = pointSegDist2D(px, py, poly[j][0], poly[j][1], poly[i][0], poly[i][1]);
    if (d < best) best = d;
  }
  return best;
}

function isInsideRegionWithMargin(px: number, py: number, region: SpreadRegionSpec, margin: number): boolean {
  const eps = 1e-6;
  if (region.kind === 'rect') {
    const hw = region.w * 0.5 - margin;
    const hh = region.h * 0.5 - margin;
    return hw >= -eps && hh >= -eps && Math.abs(px - region.cx) <= hw + eps && Math.abs(py - region.cy) <= hh + eps;
  }
  if (region.kind === 'circle') {
    const rEff = region.r - margin;
    return rEff >= -eps && Math.hypot(px - region.cx, py - region.cy) <= rEff + eps;
  }
  if (region.kind === 'slot') {
    const dx = px - region.cx, dy = py - region.cy;
    const horiz = region.w >= region.h;
    const rEff = (horiz ? region.h : region.w) * 0.5 - margin;
    const halfStraight = Math.max(0, (horiz ? region.w - region.h : region.h - region.w) * 0.5);
    if (rEff < -eps) return false;
    const dist = horiz
      ? Math.hypot(Math.max(0, Math.abs(dx) - halfStraight), dy)
      : Math.hypot(dx, Math.max(0, Math.abs(dy) - halfStraight));
    return dist <= rEff + eps;
  }
  if (!pointInPoly2D(px, py, region.points)) return false;
  return margin <= 0 || minEdgeDist2D(px, py, region.points) >= margin - eps;
}

export function generateSpreadFillPoints(params: {
  readonly region: SpreadRegionSpec;
  readonly holes?: readonly (readonly (readonly [number, number])[])[];
  readonly anchor: readonly [number, number];
  readonly spacing: number;
  readonly spacing2: number;
  readonly stagger: number;
  readonly margin: number;
  readonly explicitCount?: number;
  readonly explicitCount2?: number;
  readonly stopAfterFirst?: boolean;
}): [number, number][] {
  const { region, holes, anchor, spacing, spacing2, stagger, margin, explicitCount, explicitCount2, stopAfterFirst } = params;
  const xs = region.points.map((p) => p[0]);
  const ys = region.points.map((p) => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);

  const jMin = explicitCount2 !== undefined ? 0 : Math.ceil((minY + margin - anchor[1] - 1e-6) / spacing2);
  const jMax = explicitCount2 !== undefined ? explicitCount2 - 1 : Math.floor((maxY - margin - anchor[1] + 1e-6) / spacing2);
  const effStagger = Math.abs(stagger - 1) <= 1e-9 ? 0 : stagger;
  const out: [number, number][] = [];

  for (let j = jMin; j <= jMax; j++) {
    const py = anchor[1] + j * spacing2;
    const xShift = Math.abs(j % 2) === 1 ? effStagger * spacing : 0;
    const iMin = explicitCount !== undefined ? 0 : Math.ceil((minX + margin - anchor[0] - xShift - 1e-6) / spacing);
    const iMax = explicitCount !== undefined ? explicitCount - 1 : Math.floor((maxX - margin - anchor[0] - xShift + 1e-6) / spacing);
    for (let i = iMin; i <= iMax; i++) {
      const px = anchor[0] + i * spacing + xShift;
      if (!isInsideRegionWithMargin(px, py, region, margin)) continue;
      if (holes?.some((h) => pointInPoly2D(px, py, h) || (margin > 0 && minEdgeDist2D(px, py, h) < margin - 1e-6))) {
        continue;
      }
      out.push([px, py]);
      if (stopAfterFirst) return out;
      if (out.length > MAX_STAGGER_POINTS) {
        throw new Error(`fill_feature_pattern generated more than ${MAX_STAGGER_POINTS} instances; increase spacing or margin`);
      }
    }
  }
  return out;
}

/**
 * Emits `fill_feature_pattern` supporting rectangular grids, staggered/hexagonal rows (`stagger=<0..1>`),
 * inward boundary `margin=<len>`, and `region=rect(w,h)|circle(r)|slot(w,h)|polygon(...)` (#6079).
 */
export function emitFillFeaturePatternStatement(
  raw: string,
  env: Readonly<Record<string, number>>,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  commitNode: (node: ModelNode, targetId: string, outId: string, targetRec: BodyRecord, construct: string) => void,
): void {
  const { targetId, trailingAlias, rest } = splitTargetAndAlias(raw, 'fill_feature_pattern');
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_FILL_FP_KEYS, 'fill_feature_pattern');
  const targetRec = localBodies.get(targetId);
  if (!targetRec || targetRec.consumed) throw new Error(`Unknown body "${targetId}" in fill_feature_pattern`);
  const outId = resolveAlias(kv, trailingAlias, targetId, 'fill_feature_pattern', localBodies);
  if (!kv.region) throw new Error('fill_feature_pattern requires region=[[x,y], ...] or rect/circle/slot(...)');
  if (!kv.anchor) throw new Error('fill_feature_pattern requires anchor=[ax,ay]');

  const region = parseSpreadRegionSpec(kv.region, env, 'fill_feature_pattern region');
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
  let stagger = 0;
  if (kv.stagger !== undefined) {
    stagger = evalScalarExpr(kv.stagger, env, 'fill_feature_pattern stagger');
    if (!Number.isFinite(stagger) || stagger < 0 || stagger > 1) {
      throw new Error(`Invalid fill_feature_pattern stagger "${kv.stagger}" (expected 0..1)`);
    }
  }
  const explicitCount = kv.count !== undefined ? parseIntInRange(kv.count, env, 'fill_feature_pattern count', 1, 64) : undefined;
  const explicitCount2 = kv.count2 !== undefined ? parseIntInRange(kv.count2, env, 'fill_feature_pattern count2', 1, 64) : undefined;
  let source: BodyRef | undefined;
  if (kv.source !== undefined) {
    const srcId = parseIdent(kv.source);
    if (!srcId) throw new Error(`Invalid fill_feature_pattern source identifier "${kv.source}"`);
    const srcRec = localBodies.get(srcId);
    if (!srcRec) throw new Error(`Unknown body "${srcId}" in fill_feature_pattern`);
    source = { node: srcRec.nodeIdx, side: srcRec.side ?? 'solid' };
  }

  const m = margin ?? 0;
  const hasStagger = stagger > 1e-6 && stagger < 1 - 1e-6;
  const holeVerts = holes?.reduce((acc, h) => acc + h.length, 0) ?? 0;
  const needsAnalyticSpread =
    hasStagger ||
    region.kind === 'rect' ||
    region.kind === 'circle' ||
    region.kind === 'slot' ||
    region.points.length + holeVerts > 16;

  if (!needsAnalyticSpread) {
    if (m > 0) {
      const validPts = generateSpreadFillPoints({
        region,
        holes,
        anchor,
        spacing,
        spacing2,
        stagger: 0,
        margin: m,
        explicitCount,
        explicitCount2,
        stopAfterFirst: true,
      });
      if (validPts.length === 0) {
        throw new Error(`Invalid fill_feature_pattern margin "${kv.margin ?? m}" (expected smaller margin; leaves 0 valid points inside region)`);
      }
    }
    const maxX = Math.max(...region.points.map((p) => p[0]));
    const maxY = Math.max(...region.points.map((p) => p[1]));
    let count = explicitCount ?? Math.max(1, Math.min(64, Math.floor(Math.max(0, maxX - anchor[0] - m) / spacing) + 1));
    let count2 = explicitCount2 ?? Math.max(1, Math.min(64, Math.floor(Math.max(0, maxY - anchor[1] - m) / spacing2) + 1));
    if (count * count2 > 64 && (explicitCount === undefined || explicitCount2 === undefined)) {
      if (explicitCount !== undefined) count2 = Math.max(1, Math.floor(64 / count));
      else if (explicitCount2 !== undefined) count = Math.max(1, Math.floor(64 / count2));
      else {
        count = Math.max(1, Math.min(64, Math.floor(count * Math.sqrt(64 / (count * count2)))));
        count2 = Math.max(1, Math.min(64, Math.floor(64 / count)));
      }
    }
    const node: ModelNode = {
      kind: 'fill-feature-pattern',
      parent: { node: targetRec.nodeIdx, side: targetRec.side ?? 'solid' },
      ...(source ? { source } : {}),
      region: { points: region.points, ...(holes ? { holes } : {}) },
      anchor,
      spacing,
      count,
      spacing2,
      count2,
      ...(margin !== undefined ? { margin } : {}),
    };
    commitNode(node, targetId, outId, targetRec, 'fill_feature_pattern');
    return;
  }

  // Analytic spread / stagger expansion onto preceding subtract, union, or hole feature.
  const seedNodeIdx = source ? source.node : targetRec.nodeIdx;
  const seedNode = ctx.nodes[seedNodeIdx];
  const points = generateSpreadFillPoints({
    region,
    holes,
    anchor,
    spacing,
    spacing2,
    stagger,
    margin: m,
    explicitCount,
    explicitCount2,
  });
  if (points.length === 0) {
    throw new Error(`Invalid fill_feature_pattern margin "${kv.margin ?? m}" (expected smaller margin; leaves 0 valid points inside region)`);
  }
  const added = points.filter(([px, py]) => Math.hypot(px - anchor[0], py - anchor[1]) > 1e-5);
  if (added.length === 0) {
    if (outId !== targetId) {
      targetRec.consumed = true;
      localBodies.set(outId, { ...targetRec, consumed: false });
    }
    return;
  }
  if (seedNode?.kind === 'difference' || seedNode?.kind === 'union') {
    const toolRef = seedNode.kind === 'difference' ? seedNode.tool : seedNode.right;
    const copies = added.map(([px, py]) =>
      ctx.pushNode({ kind: 'translate', parent: toolRef, offset: [px - anchor[0], py - anchor[1], 0] }),
    );
    const mergedTools = reduceBalancedUnion(ctx, copies);
    const finalNode: ModelNode = seedNode.kind === 'difference'
      ? { kind: 'difference', parent: { node: targetRec.nodeIdx, side: targetRec.side ?? 'solid' }, tool: { node: mergedTools, side: 'solid' } }
      : { kind: 'union', left: { node: targetRec.nodeIdx, side: targetRec.side ?? 'solid' }, right: { node: mergedTools, side: 'solid' } };
    commitNode(finalNode, targetId, outId, targetRec, 'fill_feature_pattern');
    return;
  }
  if (seedNode?.kind === 'hole') {
    let curIdx = targetRec.nodeIdx;
    const origCenter = seedNode.center;
    const cx0 = typeof origCenter[0] === 'number' ? origCenter[0] : anchor[0];
    const cy0 = typeof origCenter[1] === 'number' ? origCenter[1] : anchor[1];
    for (const [px, py] of added) {
      const nextHole: ModelNode = {
        ...seedNode,
        parent: { node: curIdx, side: 'solid' },
        center: [cx0 + (px - anchor[0]), cy0 + (py - anchor[1])],
      };
      const probe = ctx.tryExtraNodeSlice(nextHole);
      if (!probe.ok) throw new Error(`fill_feature_pattern failed on "${targetId}": ${probe.errorMessage}`);
      curIdx = ctx.pushNode(nextHole);
    }
    if (outId === targetId) {
      targetRec.nodeIdx = curIdx;
      targetRec.side = 'solid';
      targetRec.loftMeta = undefined;
    } else {
      targetRec.consumed = true;
      localBodies.set(outId, { nodeIdx: curIdx, rootIdx: curIdx, consumed: false, color: targetRec.color, material: targetRec.material });
    }
    return;
  }
  throw new Error(`fill_feature_pattern with stagger/shape region requires a preceding subtract, hole, or union feature on "${targetId}"`);
}

/**
 * Resolves `repeat at=<pointListOrVar>:` into a validated non-empty array of finite 3D coordinates (#6079).
 */
export function resolveRepeatPoints3D(
  atRaw: string,
  env: Readonly<Record<string, number>>,
): [number, number, number][] {
  const trimmed = atRaw.trim();
  if (!trimmed) {
    throw new Error('Invalid repeat at "" (expected non-empty [[x,y,z], ...] point list or let variable)');
  }
  let val;
  try {
    val = evaluateBarocadValue(trimmed, env as Record<string, number>);
  } catch (err) {
    throw new Error(`Invalid repeat at "${atRaw}" (expected non-empty [[x,y,z], ...] list; ${err instanceof Error ? err.message : String(err)})`);
  }
  if (val.kind !== 'list' || val.items.length === 0 || val.items.length > MAX_REPEAT_POINTS) {
    throw new Error(`Invalid repeat at "${atRaw}" (expected non-empty list of 1..${MAX_REPEAT_POINTS} [x,y,z] points)`);
  }
  const out: [number, number, number][] = [];
  for (let idx = 0; idx < val.items.length; idx++) {
    const item = val.items[idx];
    if (item.kind !== 'list' || item.items.length !== 3) {
      throw new Error(`Invalid repeat at "${atRaw}" (expected 3D [x,y,z] coordinate at point #${idx + 1})`);
    }
    const coords: number[] = [];
    for (let k = 0; k < 3; k++) {
      const c = item.items[k];
      if (c.kind !== 'scalar' || !Number.isFinite(c.val) || c.dim === 'angle') {
        throw new Error(`Invalid repeat at "${atRaw}" (expected finite length/scalar at point #${idx + 1} component ${k})`);
      }
      coords.push(c.val);
    }
    out.push([coords[0], coords[1], coords[2]]);
  }
  return out;
}

function isNodeReferencedByActiveChild(nodes: readonly ModelNode[], targetIdx: number): boolean {
  for (let i = targetIdx + 1; i < nodes.length; i++) {
    const n = nodes[i] as Record<string, unknown> | undefined;
    if (!n || n.suppressed) continue;
    for (const key of ['parent', 'tool', 'source', 'body'] as const) {
      const ref = n[key];
      if (ref && typeof ref === 'object' && (ref as { node?: unknown }).node === targetIdx) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Unwraps zero-offset identity `translate` wrappers created by `clone` so feature patterns
 * (`rectangular_feature_pattern`, etc.) attach directly to the underlying hole/cut/boss node
 * required by `featurePatternTargetProblem`.
 */
export function unwrapFeaturePatternCloneParent(
  targetRec: BodyRecord,
  ctx: SliceEvaluatorContext,
): { readonly parent: { readonly node: number; readonly side: NonNullable<BodyRecord['side']> }; readonly bypassed: number[] } {
  let parent: { node: number; side: NonNullable<BodyRecord['side']> } = { node: targetRec.nodeIdx, side: targetRec.side ?? 'solid' };
  const bypassed: number[] = [];
  const seen = new Set<number>();
  while (parent.side === 'solid' && !seen.has(parent.node)) {
    seen.add(parent.node);
    const n = ctx.nodes[parent.node];
    if (
      n?.kind === 'translate' &&
      !n.suppressed &&
      (n.parent.side ?? 'solid') === 'solid' &&
      typeof n.offset[0] === 'number' && Math.abs(n.offset[0]) <= 1e-12 &&
      typeof n.offset[1] === 'number' && Math.abs(n.offset[1]) <= 1e-12 &&
      typeof n.offset[2] === 'number' && Math.abs(n.offset[2]) <= 1e-12
    ) {
      bypassed.push(parent.node);
      parent = { node: n.parent.node, side: 'solid' };
      continue;
    }
    break;
  }
  return { parent, bypassed };
}

/**
 * Attempts to commit a feature-pattern node into the earliest unreferenced `clone` wrapper slot
 * on `parentNodeIdx` and shift any unreferenced sibling `clone` `translate` wrappers into the
 * remaining slots after it, so `parentNodeIdx` stays a valid leaf at the pattern's node index
 * under `cad-model`'s `featurePatternTargetProblem` without leaving suppressed junk nodes.
 * Returns the committed node index, or `-1` if no clone slot swap was applicable.
 */
export function tryCommitFeaturePatternInCloneSlot(
  node: ModelNode,
  parentNodeIdx: number,
  bypassed: readonly number[],
  targetId: string,
  outId: string,
  targetRec: BodyRecord,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): number {
  if (bypassed.length !== 1) return -1;
  const bypassedIdx = bypassed[0];
  if (isNodeReferencedByActiveChild(ctx.nodes, bypassedIdx)) return -1;

  const slots: number[] = [bypassedIdx];
  const siblings: Array<{ readonly oldIdx: number; readonly node: ModelNode; readonly owners: BodyRecord[] }> = [];
  for (let k = parentNodeIdx + 1; k < ctx.nodes.length; k++) {
    if (k === bypassedIdx) continue;
    const sib = ctx.nodes[k];
    if (!sib || sib.suppressed || sib.kind !== 'translate') continue;
    if (sib.parent.node !== parentNodeIdx || (sib.parent.side ?? 'solid') !== 'solid') continue;
    if (isNodeReferencedByActiveChild(ctx.nodes, k)) return -1;
    const owners: BodyRecord[] = [];
    for (const rec of localBodies.values()) {
      if (!rec.consumed && rec.nodeIdx === k) owners.push(rec);
    }
    if (owners.length === 0) return -1;
    slots.push(k);
    siblings.push({ oldIdx: k, node: sib, owners });
  }

  slots.sort((a, b) => a - b);
  const patternSlot = slots[0];
  ctx.nodes[patternSlot] = node;
  ctx.invalidateSliceCache?.(patternSlot);

  for (let s = 0; s < siblings.length; s++) {
    const destSlot = slots[s + 1];
    const sib = siblings[s];
    ctx.nodes[destSlot] = sib.node;
    ctx.invalidateSliceCache?.(destSlot);
    if (destSlot !== sib.oldIdx) {
      for (const rec of sib.owners) rec.nodeIdx = destSlot;
      for (const rec of localBodies.values()) {
        if (rec.decalTargetNodeIdx === sib.oldIdx) rec.decalTargetNodeIdx = destSlot;
      }
    }
  }

  if (outId === targetId) {
    targetRec.nodeIdx = patternSlot;
    targetRec.side = 'solid';
    targetRec.loftMeta = undefined;
  } else {
    targetRec.consumed = true;
    localBodies.set(outId, {
      nodeIdx: patternSlot,
      rootIdx: patternSlot,
      consumed: false,
      color: targetRec.color,
      material: targetRec.material,
    });
  }
  return patternSlot;
}
