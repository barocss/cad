import type { ModelNode } from '@barocss/cad-model/doc';
import { signaturesOf, toSig, type Sig } from '@barocss/cad-model/engine';
import type { BarocadAnchorSpec } from '../types.js';
import { transformAnchor } from './anchorHelpers.js';
import { evalLengthExpr, evalScalarExpr, parseQuotedString } from './parseHelpers.js';
import type { BodyRecord, GeometryScopeSpec, SliceBody, SliceEvaluatorContext } from './types.js';

export interface ArcSweepSpec {
  readonly startDeg: number;
  readonly spanDeg: number;
  readonly clockwise: boolean;
}

export function assertUniqueBodyId(localBodies: ReadonlyMap<string, BodyRecord>, id: string): void {
  if (localBodies.has(id)) {
    throw new Error(`Duplicate body identifier "${id}" in the same scope`);
  }
}

export function parseAxisOpt(raw: string | undefined, construct: string): 'x' | 'y' | 'z' {
  if (raw === undefined) return 'z';
  const cleaned = (parseQuotedString(raw) ?? raw.replace(/^["']|["']$/g, '')).trim().toLowerCase();
  if (cleaned === 'x' || cleaned === 'y' || cleaned === 'z') return cleaned;
  throw new Error(`Invalid ${construct} axis "${raw}" (expected x | y | z)`);
}

export function axisRotDeg(axis: 'x' | 'y' | 'z'): [number, number, number] {
  if (axis === 'x') return [0, 90, 0];
  if (axis === 'y') return [-90, 0, 0];
  return [0, 0, 0];
}

export function applyAxisAndTransforms(
  ctx: SliceEvaluatorContext,
  rootIdx: number,
  axis: 'x' | 'y' | 'z',
  rot: [number, number, number],
  at: [number, number, number],
): number {
  const afterAxis = axis === 'z' ? rootIdx : ctx.applyTransforms(rootIdx, axisRotDeg(axis), [0, 0, 0]);
  return ctx.applyTransforms(afterAxis, rot, at);
}

export function registerHardwareAnchors(
  id: string,
  localSpecs: readonly { readonly name: string; readonly at: readonly [number, number, number]; readonly dir: readonly [number, number, number] }[],
  axis: 'x' | 'y' | 'z',
  rot: [number, number, number],
  at: [number, number, number],
  scope: GeometryScopeSpec,
): void {
  const localMap = scope.localAnchors as Map<string, BarocadAnchorSpec> | undefined;
  const globalMap = scope.anchors as Map<string, BarocadAnchorSpec> | undefined;
  const aRot = axisRotDeg(axis);
  for (const spec of localSpecs) {
    const afterAxis = axis === 'z'
      ? { at: spec.at, dir: spec.dir }
      : transformAnchor({ at: spec.at, dir: spec.dir }, aRot, [0, 0, 0]);
    const inScope = transformAnchor(afterAxis, rot, at);
    const localKey = `${id}.${spec.name}`;
    if (localMap && !localMap.has(localKey)) {
      localMap.set(localKey, inScope);
    }
    if (globalMap) {
      if (scope.prefix) {
        const worldAnchor = transformAnchor(inScope, scope.instanceRot, scope.instanceAt, scope.instanceMirror);
        const worldKey = `${scope.prefix}.${localKey}`;
        if (!globalMap.has(worldKey)) globalMap.set(worldKey, worldAnchor);
      } else if (!globalMap.has(localKey)) {
        globalMap.set(localKey, inScope);
      }
    }
  }
}

export function reduceBalancedUnion(ctx: SliceEvaluatorContext, indices: readonly number[]): number {
  let layer = [...indices];
  while (layer.length > 1) {
    const next: number[] = [];
    for (let i = 0; i < layer.length; i += 2) {
      if (i + 1 < layer.length) {
        next.push(
          ctx.pushNode({
            kind: 'union',
            left: { node: layer[i], side: 'solid' },
            right: { node: layer[i + 1], side: 'solid' },
          }),
        );
      } else {
        next.push(layer[i]);
      }
    }
    layer = next;
  }
  return layer[0];
}

export function pushUnion(ctx: SliceEvaluatorContext, a: number, b: number): number {
  return ctx.pushNode({
    kind: 'union',
    left: { node: a, side: 'solid' },
    right: { node: b, side: 'solid' },
  });
}

export function pushDifference(ctx: SliceEvaluatorContext, a: number, b: number): number {
  return ctx.pushNode({
    kind: 'difference',
    parent: { node: a, side: 'solid' },
    tool: { node: b, side: 'solid' },
  });
}

export function emitProbeAndPush(
  ctx: SliceEvaluatorContext,
  node: ModelNode,
  construct: string,
): number {
  const probe = ctx.tryExtraNodeSlice(node);
  if (!probe.ok) throw new Error(`${construct} failed: ${probe.errorMessage}`);
  return ctx.pushNode(node);
}

export function splitTargetAndAlias(
  rawHeader: string,
  construct: string,
): { targetId: string; trailingAlias: string; rest: string } {
  const trimmed = rawHeader.trimStart();
  const kvLead = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=/);
  if (kvLead) {
    throw new Error(`${construct} requires a target body identifier before "${kvLead[1]}=..."`);
  }
  const m = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/);
  if (!m) throw new Error(`${construct} requires a target body identifier`);
  const targetId = m[1];
  let rest = m[2].trim();
  let trailingAlias = targetId;
  const asTrailing = rest.match(/\bas\s+([A-Za-z_][A-Za-z0-9_]*)\s*$/i);
  if (asTrailing && asTrailing.index !== undefined) {
    trailingAlias = asTrailing[1];
    rest = rest.slice(0, asTrailing.index).trim();
  }
  return { targetId, trailingAlias, rest };
}

export function splitTargetAndAsAlias(
  rawHeader: string,
  construct: string,
): { targetId: string; aliasId: string; rest: string } {
  const { targetId, trailingAlias: aliasId, rest } = splitTargetAndAlias(rawHeader, construct);
  return { targetId, aliasId, rest };
}

export function splitTopLevelBrackets(raw: string): string[] {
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

export function parseIntInRange(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  label: string,
  min: number,
  max: number,
): number {
  if (raw === undefined) throw new Error(`${label} is required`);
  const val = evalScalarExpr(raw, env, label);
  const rounded = Math.round(val);
  if (!Number.isFinite(val) || Math.abs(val - rounded) > 1e-6 || rounded < min || rounded > max) {
    throw new Error(`Invalid ${label} "${raw}" (expected integer in ${min}..${max})`);
  }
  return rounded;
}

export function parseBracketIntInRange(
  raw: string,
  label: string,
  minVal: number,
  maxVal: number,
  env: Readonly<Record<string, number>>,
): number {
  const v = evalScalarExpr(raw, env, label);
  const rounded = Math.round(v);
  if (!Number.isFinite(v) || Math.abs(v - rounded) > 1e-6 || rounded < minVal || rounded > maxVal) {
    throw new Error(`${label} must be an integer in [${minVal}, ${maxVal}] (got ${raw})`);
  }
  return rounded;
}

export function parsePosLen(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  label: string,
): number {
  if (raw === undefined) throw new Error(`${label} is required`);
  const val = evalLengthExpr(raw, env, label);
  if (!Number.isFinite(val) || val <= 0) throw new Error(`Invalid ${label} "${raw}" (expected finite > 0)`);
  return val;
}

export function parseOptNonNegLen(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  label: string,
): number | undefined {
  if (raw === undefined) return undefined;
  const val = evalLengthExpr(raw, env, label);
  if (!Number.isFinite(val) || val < 0) throw new Error(`Invalid ${label} "${raw}" (expected finite >= 0)`);
  return val;
}

export function finalizeModifierBody(
  localBodies: Map<string, BodyRecord>,
  targetId: string,
  aliasId: string,
  target: BodyRecord,
  newNodeIdx: number,
): void {
  if (aliasId === targetId) {
    localBodies.set(targetId, { ...target, nodeIdx: newNodeIdx, loftMeta: undefined });
  } else {
    target.consumed = true;
    localBodies.set(aliasId, { ...target, nodeIdx: newNodeIdx, rootIdx: newNodeIdx, consumed: false, loftMeta: undefined });
  }
}

export function preserveUnstitchedSiblings(
  targetRec: BodyRecord,
  targetId: string,
  localBodies: Map<string, BodyRecord>,
): void {
  if (!targetRec.detachedSide || !targetRec.partCount || targetRec.partCount <= 1) return;
  const origNodeIdx = targetRec.nodeIdx;
  const count = targetRec.partCount;
  const preferredBase = targetRec.unstitchSourceId;
  for (let k = 0; k < count; k++) {
    const s = `part${k}` as const;
    if (s === targetRec.detachedSide) continue;
    let remId: string;
    if (k === 0 && count === 2 && preferredBase) {
      const existing = localBodies.get(preferredBase);
      if (!existing || existing.consumed) {
        remId = preferredBase;
      } else {
        remId = `${targetId}_rem`;
        let suffix = 2;
        while (localBodies.has(remId)) remId = `${targetId}_rem_${suffix++}`;
      }
    } else {
      const base = preferredBase ?? targetId;
      remId = count > 2 ? `${base}_rem_${k}` : `${targetId}_rem`;
      let suffix = 2;
      while (localBodies.has(remId)) remId = `${base}_rem_${suffix++}`;
    }
    localBodies.set(remId, {
      nodeIdx: origNodeIdx,
      rootIdx: origNodeIdx,
      side: s,
      consumed: false,
      color: targetRec.color,
      material: targetRec.material,
    });
  }
}

export function buildFaceSigMap(body: SliceBody, faceNames: readonly string[]): Record<string, Sig> {
  const { faces: sigMap } = signaturesOf(body, 'individual');
  const out: Record<string, Sig> = {};
  for (const name of faceNames) {
    const sig = sigMap.get(name) ?? sigMap.get(name.replace(/#\d+$/, ''));
    if (sig) out[name] = toSig(sig);
  }
  return out;
}
