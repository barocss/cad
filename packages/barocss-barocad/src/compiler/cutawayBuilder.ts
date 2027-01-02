import { assertCommandSpecKeys } from './commandSpec.js';
import {
  evalLengthExpr,
  splitTopLevelCommas,
} from './parseHelpers.js';
import { resolveStatementForLine, statementKvToStrings, valueExprToRaw } from '../parser/parse.js';
import { getUpstreamNodeRefs } from './pathAndSweepBuilders.js';
import { computeAabbFromSliceBody, type Aabb3Tuple } from './placeTransforms.js';
import type { ModelNode } from '@barocss/cad-model/doc';
import type { BarocadInstanceSpec } from '../types.js';
import type { BodyRecord, SliceEvaluatorContext, SourceLine } from './types.js';

export type CutawayAxis = 'x' | 'y' | 'z';
export type CutawayKeep = 'positive' | 'negative';
export type SignedCutawayAxis = {
  readonly axis: CutawayAxis;
  readonly sign: 1 | -1;
};

export interface PlaneCutawaySpec {
  readonly mode: 'plane';
  readonly lineNo: number;
  readonly axis: CutawayAxis;
  readonly offset: number;
  readonly keep: CutawayKeep;
  readonly exclude: readonly string[];
}

export interface QuadrantCutawaySpec {
  readonly mode: 'quadrant';
  readonly lineNo: number;
  readonly axes: readonly [SignedCutawayAxis, SignedCutawayAxis];
  readonly offset: readonly [number, number];
  readonly exclude: readonly string[];
}

export type CutawaySpec = PlaneCutawaySpec | QuadrantCutawaySpec;

const CUTAWAY_LINE_RE = /^cutaway(?:\s+|$)/i;
const EXCLUDE_ID_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?$/;
const AXIS_INDEX: Record<CutawayAxis, 0 | 1 | 2> = { x: 0, y: 1, z: 2 };

function normZero(v: number): number {
  return Object.is(v, -0) ? 0 : v;
}

/**
 * Separates top-level `cutaway ...` directive lines from the rest of the
 * geometry lines without mutating `assemblyAndRepeat.ts`.
 */
export function extractCutawayLines(lines: readonly SourceLine[]): {
  readonly cutawayLines: SourceLine[];
  readonly remainingLines: SourceLine[];
} {
  const cutawayLines: SourceLine[] = [];
  const remainingLines: SourceLine[] = [];
  for (const line of lines) {
    if (CUTAWAY_LINE_RE.test(line.text)) {
      cutawayLines.push(line);
    } else {
      remainingLines.push(line);
    }
  }
  return { cutawayLines, remainingLines };
}

function parseExcludeList(raw: string | undefined, lineNo: number): string[] {
  if (raw === undefined) return [];
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error(`Line ${lineNo}: cutaway exclude must be a bracketed list [id1, id2, ...], got "${raw}"`);
  }
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return [];
  const items = splitTopLevelCommas(inner);
  const out: string[] = [];
  for (const item of items) {
    const id = item.trim();
    if (!EXCLUDE_ID_RE.test(id)) {
      throw new Error(`Line ${lineNo}: cutaway exclude contains invalid identifier "${id}"`);
    }
    out.push(id);
  }
  return out;
}

function parseSignedAxisToken(raw: string, lineNo: number): SignedCutawayAxis {
  const t = raw.trim().toLowerCase();
  const m = t.match(/^([+-])([xyz])$/);
  if (!m) {
    throw new Error(
      `Line ${lineNo}: cutaway quadrant token must be one of +x, -x, +y, -y, +z, -z, got "${raw.trim()}"`,
    );
  }
  return {
    sign: m[1] === '+' ? 1 : -1,
    axis: m[2] as CutawayAxis,
  };
}

function parseQuadrantSpec(raw: string, lineNo: number): [SignedCutawayAxis, SignedCutawayAxis] {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error(`Line ${lineNo}: cutaway quadrant must be a 2-element signed axis pair like [+x, -y], got "${raw}"`);
  }
  const inner = trimmed.slice(1, -1).trim();
  const parts = splitTopLevelCommas(inner);
  if (parts.length !== 2) {
    throw new Error(`Line ${lineNo}: cutaway quadrant requires exactly 2 signed axes, got ${parts.length}`);
  }
  const a0 = parseSignedAxisToken(parts[0], lineNo);
  const a1 = parseSignedAxisToken(parts[1], lineNo);
  if (a0.axis === a1.axis) {
    throw new Error(
      `Line ${lineNo}: cutaway quadrant cannot repeat axis "${a0.axis}" (${parts[0].trim()}, ${parts[1].trim()})`,
    );
  }
  return [a0, a1];
}

function parseFiniteOffsetExpr(raw: string, env: Record<string, number>, lineNo: number, label: string): number {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(`Line ${lineNo}: cutaway ${label} cannot be empty`);
  }
  const lower = trimmed.toLowerCase();
  if (lower === 'nan' || lower === 'infinity' || lower === '+infinity' || lower === '-infinity' || lower === 'inf' || lower === '+inf' || lower === '-inf') {
    throw new Error(`Line ${lineNo}: cutaway ${label} must be finite, got "${raw}"`);
  }
  const val = evalLengthExpr(trimmed, env, `cutaway ${label}`);
  if (!Number.isFinite(val)) {
    throw new Error(`Line ${lineNo}: cutaway ${label} must evaluate to a finite number, got ${val}`);
  }
  return normZero(val);
}

/**
 * Parses and validates top-level `cutaway` directive lines into structured specs.
 */
export function parseCutawayDirectives(
  lines: readonly SourceLine[],
  env: Record<string, number>,
  errors: string[],
): CutawaySpec[] {
  const specs: CutawaySpec[] = [];
  for (const line of lines) {
    try {
      const stmt = resolveStatementForLine(line);
      if (stmt.hasBlockColon) {
        throw new Error(`Line ${line.lineNo}: Unexpected trailing ":" on cutaway`);
      }
      if (stmt.hasTopLevelComma) {
        throw new Error(`Line ${line.lineNo}: Unexpected "," in cutaway (use space-separated key=value options)`);
      }
      if (stmt.positional.length > 0) {
        throw new Error(
          `Line ${line.lineNo}: Unexpected token "${valueExprToRaw(stmt.positional[0])}" (expected key=value)`,
        );
      }
      const kv = statementKvToStrings(stmt);
      assertCommandSpecKeys(kv, 'cutaway');

      const hasPlane = kv.plane !== undefined;
      const hasQuadrant = kv.quadrant !== undefined;
      if (hasPlane && hasQuadrant) {
        throw new Error(`Line ${line.lineNo}: cutaway cannot combine "plane" and "quadrant"`);
      }
      if (!hasPlane && !hasQuadrant) {
        throw new Error(`Line ${line.lineNo}: cutaway requires either "plane=x|y|z" or "quadrant=[±a, ±b]"`);
      }

      const exclude = parseExcludeList(kv.exclude, line.lineNo);

      if (hasPlane) {
        const axisToken = kv.plane.trim().toLowerCase();
        if (axisToken !== 'x' && axisToken !== 'y' && axisToken !== 'z') {
          throw new Error(`Line ${line.lineNo}: cutaway plane must be x, y, or z, got "${kv.plane}"`);
        }
        const keepToken = (kv.keep ?? 'positive').trim().toLowerCase();
        if (keepToken !== 'positive' && keepToken !== 'negative') {
          throw new Error(`Line ${line.lineNo}: cutaway keep must be "positive" or "negative", got "${kv.keep}"`);
        }
        let offset = 0;
        if (kv.offset !== undefined) {
          const offTrim = kv.offset.trim();
          if (offTrim.startsWith('[')) {
            throw new Error(`Line ${line.lineNo}: cutaway plane offset must be a scalar length expression, got "${kv.offset}"`);
          }
          offset = parseFiniteOffsetExpr(offTrim, env, line.lineNo, 'offset');
        }
        specs.push({
          mode: 'plane',
          lineNo: line.lineNo,
          axis: axisToken,
          offset,
          keep: keepToken,
          exclude,
        });
      } else {
        if (kv.keep !== undefined) {
          throw new Error(`Line ${line.lineNo}: cutaway "keep" is only valid with "plane=", not "quadrant="`);
        }
        const axes = parseQuadrantSpec(kv.quadrant, line.lineNo);
        let offset: [number, number] = [0, 0];
        if (kv.offset !== undefined) {
          const offTrim = kv.offset.trim();
          if (!offTrim.startsWith('[') || !offTrim.endsWith(']')) {
            throw new Error(`Line ${line.lineNo}: cutaway quadrant offset must be a 2-element list [ox, oy], got "${kv.offset}"`);
          }
          const parts = splitTopLevelCommas(offTrim.slice(1, -1).trim());
          if (parts.length !== 2) {
            throw new Error(`Line ${line.lineNo}: cutaway quadrant offset requires exactly 2 values, got ${parts.length}`);
          }
          offset = [
            parseFiniteOffsetExpr(parts[0], env, line.lineNo, 'offset[0]'),
            parseFiniteOffsetExpr(parts[1], env, line.lineNo, 'offset[1]'),
          ];
        }
        specs.push({
          mode: 'quadrant',
          lineNo: line.lineNo,
          axes,
          offset,
          exclude,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(/^Line \d+/i.test(msg) ? msg : `Line ${line.lineNo}: ${msg}`);
    }
  }
  return specs;
}

function buildExcludedPrefixes(
  exclude: readonly string[],
  instances?: readonly BarocadInstanceSpec[],
): { readonly exact: Set<string>; readonly basePartNames: Set<string>; readonly instancePrefixes: Set<string> } {
  const exact = new Set<string>(exclude);
  const basePartNames = new Set<string>();
  const instancePrefixes = new Set<string>();
  for (const id of exclude) {
    if (!id.includes('.')) basePartNames.add(id);
  }
  if (instances) {
    for (const inst of instances) {
      if (exact.has(inst.templateName)) {
        instancePrefixes.add(inst.instanceName);
      }
    }
  }
  return { exact, basePartNames, instancePrefixes };
}

function isBodyExcluded(
  key: string,
  matchers: { readonly exact: Set<string>; readonly basePartNames: Set<string>; readonly instancePrefixes: Set<string> },
): boolean {
  if (matchers.exact.has(key)) return true;
  for (const id of matchers.exact) {
    if (key.startsWith(`${id}.`)) return true;
  }
  for (const instPrefix of matchers.instancePrefixes) {
    if (key === instPrefix || key.startsWith(`${instPrefix}.`)) return true;
  }
  const dotIdx = key.lastIndexOf('.');
  if (dotIdx !== -1 && matchers.basePartNames.has(key.slice(dotIdx + 1))) {
    return true;
  }
  return false;
}

function aabbsOverlap(a: Aabb3Tuple, b: Aabb3Tuple): boolean {
  return (
    a.min[0] < b.max[0] && a.max[0] > b.min[0] &&
    a.min[1] < b.max[1] && a.max[1] > b.min[1] &&
    a.min[2] < b.max[2] && a.max[2] > b.min[2]
  );
}

function aabbContainedIn(inner: Aabb3Tuple, outer: Aabb3Tuple): boolean {
  const eps = 1e-6;
  return (
    inner.min[0] >= outer.min[0] - eps && inner.max[0] <= outer.max[0] + eps &&
    inner.min[1] >= outer.min[1] - eps && inner.max[1] <= outer.max[1] + eps &&
    inner.min[2] >= outer.min[2] - eps && inner.max[2] <= outer.max[2] + eps
  );
}

function buildCutterBoxAabb(spec: CutawaySpec, agg: Aabb3Tuple): Aabb3Tuple | null {
  const dx = agg.max[0] - agg.min[0];
  const dy = agg.max[1] - agg.min[1];
  const dz = agg.max[2] - agg.min[2];
  const maxExtent = Math.max(dx, dy, dz, 1);
  const pad = Math.max(50, maxExtent * 2);
  const min: [number, number, number] = [agg.min[0] - pad, agg.min[1] - pad, agg.min[2] - pad];
  const max: [number, number, number] = [agg.max[0] + pad, agg.max[1] + pad, agg.max[2] + pad];

  if (spec.mode === 'plane') {
    const idx = AXIS_INDEX[spec.axis];
    if (spec.keep === 'positive') {
      max[idx] = spec.offset;
    } else {
      min[idx] = spec.offset;
    }
  } else {
    for (let k = 0; k < 2; k++) {
      const sa = spec.axes[k];
      const off = spec.offset[k];
      const idx = AXIS_INDEX[sa.axis];
      if (sa.sign > 0) {
        min[idx] = off;
      } else {
        max[idx] = off;
      }
    }
  }

  for (let i = 0; i < 3; i++) {
    if (!(max[i] > min[i] + 1e-6)) return null;
  }
  return { min, max };
}

function pushCutterBoxNode(sliceCtx: SliceEvaluatorContext, box: Aabb3Tuple): number {
  const [x0, y0, z0] = box.min;
  const [x1, y1, z1] = box.max;
  const skIdx = sliceCtx.pushNode({
    kind: 'sketch',
    profile: 'polygon',
    points: [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ],
    plane: { origin: [0, 0, z0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  return sliceCtx.pushNode({ kind: 'extrude', sketch: skIdx, height: z1 - z0 });
}

/**
 * Applies assembly-wide solid `cutaway` directives directly to `emittedBodies`
 * using watertight B-Rep boolean subtraction with finite world cutter boxes.
 */
export function applyCutawayDirectives(
  specs: readonly CutawaySpec[],
  emittedBodies: Map<string, BodyRecord>,
  sliceCtx: SliceEvaluatorContext,
  warnings: string[],
  instances?: readonly BarocadInstanceSpec[],
): void {
  for (const spec of specs) {
    const matchers = buildExcludedPrefixes(spec.exclude, instances);
    const measured: { key: string; rec: BodyRecord; aabb: Aabb3Tuple }[] = [];
    let totalActiveCount = 0;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    for (const [key, rec] of emittedBodies) {
      if (rec.consumed) continue;
      totalActiveCount++;
      if (isBodyExcluded(key, matchers) || (rec.decalOf !== undefined && isBodyExcluded(rec.decalOf, matchers))) continue;
      const sliced = sliceCtx.evaluateTargetSlice(rec.nodeIdx, rec.side ?? 'solid');
      if (!sliced.ok) continue;
      const aabb = computeAabbFromSliceBody(sliced.body);
      if (!aabb) continue;
      measured.push({ key, rec, aabb });
      if (aabb.min[0] < minX) minX = aabb.min[0];
      if (aabb.min[1] < minY) minY = aabb.min[1];
      if (aabb.min[2] < minZ) minZ = aabb.min[2];
      if (aabb.max[0] > maxX) maxX = aabb.max[0];
      if (aabb.max[1] > maxY) maxY = aabb.max[1];
      if (aabb.max[2] > maxZ) maxZ = aabb.max[2];
    }

    if (measured.length === 0 || !Number.isFinite(minX)) continue;
    const cutterBox = buildCutterBoxAabb(spec, { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] });
    if (!cutterBox) continue;

    const toCull: string[] = [];
    const toCut: { key: string; rec: BodyRecord }[] = [];
    for (const { key, rec, aabb } of measured) {
      if (!aabbsOverlap(aabb, cutterBox)) continue;
      if (aabbContainedIn(aabb, cutterBox)) {
        toCull.push(key);
        continue;
      }
      toCut.push({ key, rec });
    }

    const culledRoots: number[] = [];
    if (toCull.length > 0) {
      if (totalActiveCount - toCull.length <= 0) {
        warnings.push(
          `Line ${spec.lineNo}: cutaway cutter completely encloses all active bodies (${toCull.length}); skipped culling to avoid empty assembly.`,
        );
      } else {
        for (const key of toCull) {
          const rec = emittedBodies.get(key);
          if (rec) culledRoots.push(rec.nodeIdx);
          emittedBodies.delete(key);
        }
      }
    }

    if (toCut.length > 0) {
      const cutterNodeIdx = pushCutterBoxNode(sliceCtx, cutterBox);
      for (const { key, rec } of toCut) {
        const side = rec.side ?? 'solid';
        const diffIdx = side === 'solid'
          ? sliceCtx.pushRobustDifferenceNode(rec.nodeIdx, cutterNodeIdx, 'cutaway_cutter')
          : sliceCtx.pushNode({
              kind: 'difference',
              parent: { node: rec.nodeIdx, side },
              tool: { node: cutterNodeIdx, side: 'solid' },
            });
        emittedBodies.set(key, {
          ...rec,
          nodeIdx: diffIdx,
          side: 'solid',
          loftMeta: undefined,
          // Cutaway alters the decal geometry via boolean subtraction; clear
          // high-level decal re-emission metadata so decompile preserves the
          // clipped B-Rep instead of regenerating un-cut ticks/text (#6363).
          decalScaleTicks: undefined,
          decalText: undefined,
        });
      }
      // Cutting a host body shifts its face centroid; clear high-level host-relative
      // decal metadata on any un-cut decal attached to a cut host so decompile preserves
      // its exact world-space B-Rep instead of re-projecting onto the shifted cut face (#6680).
      const cutHostKeys = new Set(toCut.map(({ key }) => key));
      for (const [dKey, dRec] of emittedBodies) {
        if (dRec.consumed || cutHostKeys.has(dKey)) continue;
        if (dRec.decalOf !== undefined && cutHostKeys.has(dRec.decalOf) && (dRec.decalText || dRec.decalScaleTicks)) {
          emittedBodies.set(dKey, {
            ...dRec,
            decalScaleTicks: undefined,
            decalText: undefined,
          });
        }
      }
    }

    if (culledRoots.length > 0) {
      suppressExclusiveUpstreamNodes(sliceCtx.nodes, emittedBodies, culledRoots);
    }
  }
}

function suppressExclusiveUpstreamNodes(
  nodes: ModelNode[],
  emittedBodies: ReadonlyMap<string, BodyRecord>,
  culledRoots: readonly number[],
): void {
  const keepReachable = new Set<number>();
  const stack: number[] = [];
  for (const rec of emittedBodies.values()) {
    if (rec.consumed) continue;
    if (!keepReachable.has(rec.nodeIdx)) {
      keepReachable.add(rec.nodeIdx);
      stack.push(rec.nodeIdx);
    }
  }
  while (stack.length > 0) {
    const idx = stack.pop()!;
    const node = nodes[idx];
    if (!node) continue;
    // #6457: `belt.wheels` is a parameter-only reference (beltFeature reads wheel center/pitch/teeth
    // from doc.nodes directly without requiring an emitted wheel B-Rep). Skipping `wheels` here
    // ensures a fully-culled pulley/sprocket is suppressed instead of leaking as an uncut body
    // missing doc.bodies metadata (and falling back to default material).
    const refs = node.kind === 'belt'
      ? getUpstreamNodeRefs(node).filter((ref) => !node.wheels.includes(ref))
      : getUpstreamNodeRefs(node);
    for (const ref of refs) {
      if (!keepReachable.has(ref)) {
        keepReachable.add(ref);
        stack.push(ref);
      }
    }
  }

  const visited = new Set<number>();
  for (const rootIdx of culledRoots) {
    if (!keepReachable.has(rootIdx) && !visited.has(rootIdx)) {
      visited.add(rootIdx);
      stack.push(rootIdx);
    }
  }
  while (stack.length > 0) {
    const idx = stack.pop()!;
    const node = nodes[idx];
    if (!node) continue;
    if (node.kind !== 'sketch') {
      nodes[idx] = { ...node, suppressed: true };
    }
    for (const ref of getUpstreamNodeRefs(node)) {
      if (!keepReachable.has(ref) && !visited.has(ref)) {
        visited.add(ref);
        stack.push(ref);
      }
    }
  }
}
