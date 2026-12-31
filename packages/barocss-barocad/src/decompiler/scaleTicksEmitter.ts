import { bodyKey, type ModelNode, type StudioDoc } from '@barocss/cad-model/doc';
import { getUpstreamNodeRefs } from '../compiler/pathAndSweepBuilders.js';
import { defaultScaleTicksMajorEvery } from '../compiler/scaleTicksBuilder.js';
import type { DecompileTransformContext } from './transformFolding.js';
import { fmtNum } from './transformFolding.js';

interface DecalScaleTickEntry {
  readonly targetNodeIdx?: number;
  readonly face?: 'curved' | 'conical' | 'planar';
  readonly side?: 'top' | 'bottom' | 'front' | 'back' | 'left' | 'right' | 'inward' | 'outward';
  readonly at?: readonly [number, number];
  readonly r?: number;
  readonly count: number;
  readonly majorEvery: number;
  readonly h?: number;
  readonly width?: number;
  readonly depth?: number;
  readonly axis?: 'x' | 'y' | 'z';
  readonly color?: string;
  readonly materialName?: string;
  readonly labels?: 'deg';
  readonly customLabels?: readonly string[];
  readonly labelEvery?: number;
  readonly labelSize?: number;
  readonly labelMin?: number;
  readonly labelMax?: number;
  readonly labelDecimals?: number;
  readonly start?: number;
  readonly span?: number;
  readonly clockwise?: boolean;
  readonly labelOrientation?: 'radial' | 'upright';
  readonly labelUp?: readonly [number, number, number];
  readonly labelR?: number;
}

interface DecalTextEntry {
  readonly targetNodeIdx?: number;
  readonly op?: 'emboss' | 'engrave';
  readonly text: string;
  readonly depth: number;
  readonly size: number;
  readonly face: 'top' | 'bottom' | 'front' | 'back' | 'left' | 'right' | 'curved';
  readonly at?: readonly [number, number];
  readonly arcR?: number;
  readonly arcStart?: number;
  readonly clockwise?: boolean;
  readonly axis?: 'x' | 'y' | 'z';
  readonly rot?: number;
  readonly color?: string;
  readonly materialName?: string;
}

export interface DecompiledScaleTicksContext {
  readonly decalEntries: readonly DecalScaleTickEntry[];
  readonly textDecalEntries: readonly DecalTextEntry[];
  readonly engraveOpByNodeIdx: ReadonlyMap<number, DecalScaleTickEntry>;
}

const SCALE_TICKS_PREFIX = 'barocad:scaleTicks:';
const TEXT_DECAL_PREFIX = 'barocad:textDecal:';
const DECAL_HOST_PREFIX = 'barocad:decal:';

function resolveDecalTargetNodeIdx(
  matMeta: Readonly<Record<string, string>>,
  decalKey: string,
  parsedTargetKey: string | undefined,
  keyToNodeIdx: ReadonlyMap<string, number>,
): number | undefined {
  const mappedHostKey = matMeta[`${DECAL_HOST_PREFIX}${decalKey}`];
  if (typeof mappedHostKey === 'string') {
    const mappedIdx = keyToNodeIdx.get(mappedHostKey);
    if (mappedIdx !== undefined) return mappedIdx;
  }
  return parsedTargetKey ? keyToNodeIdx.get(parsedTargetKey) : undefined;
}

function collectExclusiveUpstream(nodes: readonly ModelNode[], rootIdx: number, refCounts: readonly number[]): Set<number> {
  const out = new Set<number>();
  const stack = [rootIdx];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur < 0 || cur >= nodes.length || out.has(cur)) continue;
    out.add(cur);
    for (const ref of getUpstreamNodeRefs(nodes[cur])) {
      if (ref >= 0 && ref < nodes.length && refCounts[ref] <= 1 && !out.has(ref)) {
        stack.push(ref);
      }
    }
  }
  return out;
}

function hasRotateTransform(nodes: readonly ModelNode[], rootIdx: number): boolean {
  let cur = rootIdx;
  const seen = new Set<number>();
  while (cur >= 0 && cur < nodes.length && !seen.has(cur)) {
    seen.add(cur);
    const n = nodes[cur];
    if (!n) return false;
    if (n.kind === 'rotate') {
      const a = n.angle;
      if (typeof a !== 'number' || Math.abs(a) > 1e-9) return true;
      cur = n.parent.node;
      continue;
    }
    if (n.kind === 'translate') {
      cur = n.parent.node;
      continue;
    }
    break;
  }
  return false;
}

function formatScaleTicksLine(targetId: string, spec: DecalScaleTickEntry, mode: 'decal' | 'engrave'): string {
  const sideArg = spec.side ? ` side=${spec.side}` : '';
  const atArg = spec.at && (Math.abs(spec.at[0]) > 1e-6 || Math.abs(spec.at[1]) > 1e-6)
    ? ` at=[${fmtNum(spec.at[0])}, ${fmtNum(spec.at[1])}]`
    : '';
  const rArg = spec.r !== undefined ? ` r=${fmtNum(spec.r)}` : '';
  const omitMajor = spec.majorEvery === 5 && defaultScaleTicksMajorEvery(spec.count) === 5;
  const majorArg = omitMajor ? '' : ` major_every=${spec.majorEvery}`;
  const hArg = spec.h !== undefined ? ` h=${fmtNum(spec.h)}` : '';
  const widthArg = spec.width !== undefined ? ` width=${fmtNum(spec.width)}` : '';
  const depthArg = spec.depth !== undefined ? ` depth=${fmtNum(spec.depth)}` : '';
  const startArg = spec.start !== undefined && Math.abs(spec.start) > 1e-6 ? ` start=${fmtNum(spec.start)}` : '';
  const spanArg = spec.span !== undefined && Math.abs(spec.span - 360) > 1e-6 ? ` span=${fmtNum(spec.span)}` : '';
  const cwArg = spec.clockwise ? ' clockwise=true' : '';
  const modeArg = mode === 'engrave' ? ' mode=engrave' : '';
  const axisArg = spec.axis ? ` axis=${spec.axis}` : '';
  const colorArg = mode === 'decal' && spec.color ? ` color="${spec.color}"` : '';
  const matArg = mode === 'decal' && spec.materialName ? ` material=${spec.materialName}` : '';
  const labelUpArg = spec.labelUp ? ` label_up=[${fmtNum(spec.labelUp[0])}, ${fmtNum(spec.labelUp[1])}, ${fmtNum(spec.labelUp[2])}]` : '';
  const labelRArg = spec.labelR !== undefined ? ` label_r=${fmtNum(spec.labelR)}` : '';
  const labelsArg = mode === 'decal' && spec.labels === 'deg'
    ? ` labels=deg${spec.labelEvery !== undefined ? ` label_every=${spec.labelEvery}` : ''}${spec.labelSize !== undefined ? ` label_size=${fmtNum(spec.labelSize)}` : ''}${spec.labelMin !== undefined ? ` label_min=${fmtNum(spec.labelMin)}` : ''}${spec.labelMax !== undefined ? ` label_max=${fmtNum(spec.labelMax)}` : ''}${spec.labelDecimals !== undefined ? ` label_decimals=${spec.labelDecimals}` : ''}${spec.labelOrientation ? ` label_orientation=${spec.labelOrientation}` : ''}${labelUpArg}${labelRArg}`
    : spec.customLabels && spec.customLabels.length > 0
      ? ` labels=[${spec.customLabels.map((s) => JSON.stringify(s)).join(', ')}]${spec.labelEvery !== undefined ? ` label_every=${spec.labelEvery}` : ''}${spec.labelSize !== undefined ? ` label_size=${fmtNum(spec.labelSize)}` : ''}${spec.labelOrientation ? ` label_orientation=${spec.labelOrientation}` : ''}${labelUpArg}${labelRArg}`
      : '';
  return `scale_ticks ${targetId} face=${spec.face ?? 'curved'}${sideArg}${atArg}${rArg} count=${spec.count}${majorArg}${hArg}${widthArg}${depthArg}${startArg}${spanArg}${cwArg}${modeArg}${axisArg}${labelsArg}${colorArg}${matArg}`;
}

function formatTextDecalLine(targetId: string, spec: DecalTextEntry): string {
  const sizeArg = Math.abs(spec.size - 6) > 1e-6 ? ` size=${fmtNum(spec.size)}` : '';
  const faceArg = spec.face !== 'top' ? ` face=${spec.face}` : '';
  const atArg = spec.at && (Math.abs(spec.at[0]) > 1e-6 || Math.abs(spec.at[1]) > 1e-6)
    ? ` at=[${fmtNum(spec.at[0])}, ${fmtNum(spec.at[1])}]`
    : '';
  const arcRArg = spec.arcR !== undefined ? ` arc_r=${fmtNum(spec.arcR)}` : '';
  const arcStartArg = spec.arcStart !== undefined && Math.abs(spec.arcStart) > 1e-6 ? ` arc_start=${fmtNum(spec.arcStart)}` : '';
  const cwArg = spec.arcR !== undefined && spec.clockwise === false ? ' clockwise=false' : '';
  const axisArg = spec.axis ? ` axis=${spec.axis}` : '';
  const rotArg = spec.rot !== undefined && Math.abs(spec.rot) > 1e-6 ? ` rot=${fmtNum(spec.rot)}` : '';
  const colorArg = spec.color ? ` color="${spec.color}"` : '';
  const matArg = spec.materialName ? ` material=${spec.materialName}` : '';
  const op = spec.op === 'engrave' ? 'engrave' : 'emboss';
  return `${op} ${targetId} text=${JSON.stringify(spec.text)} depth=${fmtNum(spec.depth)}${sizeArg}${faceArg}${atArg}${arcRArg}${arcStartArg}${cwArg}${axisArg}${rotArg} mode=decal${colorArg}${matArg}`;
}

export function prepareDecompiledScaleTicks(
  doc: StudioDoc,
  materialByKey?: Map<string, string>,
): { ctx: DecompiledScaleTicksContext; doc: StudioDoc; folded: Set<number> } {
  const folded = new Set<number>();
  const nodes = doc.nodes ?? [];
  const matMeta = doc.render?.materials;
  const keyToNodeIdx = new Map<string, number>();
  const refCounts = new Array<number>(nodes.length).fill(0);
  const consumers: number[][] = Array.from({ length: nodes.length }, () => []);
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (!n) continue;
    keyToNodeIdx.set(bodyKey({ node: i, side: 'solid' }, nodes), i);
    for (const ref of getUpstreamNodeRefs(n)) {
      if (ref >= 0 && ref < nodes.length) {
        refCounts[ref]++;
        consumers[ref].push(i);
      }
    }
  }

  const decalEntries: DecalScaleTickEntry[] = [];
  const textDecalEntries: DecalTextEntry[] = [];
  if (matMeta) {
    for (const [k, raw] of Object.entries(matMeta)) {
      if (k.startsWith(TEXT_DECAL_PREFIX) && typeof raw === 'string') {
        const decalKey = k.slice(TEXT_DECAL_PREFIX.length);
        const decalIdx = keyToNodeIdx.get(decalKey);
        if (decalIdx === undefined || nodes[decalIdx]?.suppressed) continue;
        try {
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          if (parsed.arcR === undefined && parsed.face !== 'curved' && hasRotateTransform(nodes, decalIdx)) continue;
          const text = typeof parsed.text === 'string' ? parsed.text : undefined;
          const depth = Number(parsed.depth);
          const size = Number(parsed.size);
          const face = parsed.face;
          if (
            !text ||
            !Number.isFinite(depth) ||
            !Number.isFinite(size) ||
            (face !== 'top' && face !== 'bottom' && face !== 'front' && face !== 'back' && face !== 'left' && face !== 'right' && face !== 'curved')
          ) {
            continue;
          }
          const targetKey = typeof parsed.targetKey === 'string' ? parsed.targetKey : undefined;
          const mappedMat = materialByKey?.get(decalKey);
          const rawColor = typeof parsed.color === 'string' ? parsed.color : doc.bodies?.[decalKey]?.color;
          const color = mappedMat
            ? (typeof parsed.color === 'string' ? parsed.color : undefined)
            : rawColor;
          const rawAt = Array.isArray(parsed.at) && parsed.at.length === 2
            ? [Number(parsed.at[0]), Number(parsed.at[1])] as const
            : undefined;
          const at = rawAt && Number.isFinite(rawAt[0]) && Number.isFinite(rawAt[1]) ? rawAt : undefined;
          const arcRRaw = parsed.arcR !== undefined ? Number(parsed.arcR) : undefined;
          const arcR = arcRRaw !== undefined && Number.isFinite(arcRRaw) && arcRRaw > 0 ? arcRRaw : undefined;
          const arcStartRaw = parsed.arcStart !== undefined ? Number(parsed.arcStart) : undefined;
          const arcStart = arcStartRaw !== undefined && Number.isFinite(arcStartRaw) ? arcStartRaw : undefined;
          const clockwise = parsed.clockwise === false ? false : undefined;
          const axis = parsed.axis === 'x' || parsed.axis === 'y' || parsed.axis === 'z' ? parsed.axis : undefined;
          const rotRaw = parsed.rot !== undefined ? Number(parsed.rot) : undefined;
          const rot = rotRaw !== undefined && Number.isFinite(rotRaw) ? rotRaw : undefined;
          const op = parsed.op === 'engrave' ? 'engrave' : undefined;
          textDecalEntries.push({
            targetNodeIdx: resolveDecalTargetNodeIdx(matMeta, decalKey, targetKey, keyToNodeIdx),
            ...(op ? { op } : {}),
            text,
            depth,
            size,
            face,
            ...(at ? { at } : {}),
            ...(arcR !== undefined ? { arcR } : {}),
            ...(arcStart !== undefined ? { arcStart } : {}),
            ...(clockwise === false ? { clockwise: false } : {}),
            ...(axis ? { axis } : {}),
            ...(rot !== undefined ? { rot } : {}),
            ...(color ? { color } : {}),
            ...(mappedMat ? { materialName: mappedMat } : {}),
          });
          for (const u of collectExclusiveUpstream(nodes, decalIdx, refCounts)) folded.add(u);
        } catch {
          // Ignore malformed metadata entries.
        }
        continue;
      }
      if (!k.startsWith(SCALE_TICKS_PREFIX) || typeof raw !== 'string') continue;
      const decalKey = k.slice(SCALE_TICKS_PREFIX.length);
      const decalIdx = keyToNodeIdx.get(decalKey);
      if (decalIdx === undefined || nodes[decalIdx]?.suppressed) continue;
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const count = Number(parsed.count);
        const majorEvery = Number(parsed.majorEvery);
        const h = parsed.h !== undefined ? Number(parsed.h) : undefined;
        const width = parsed.width !== undefined ? Number(parsed.width) : undefined;
        const depth = parsed.depth !== undefined ? Number(parsed.depth) : undefined;
        if (
          !Number.isFinite(count) ||
          !Number.isFinite(majorEvery) ||
          (h !== undefined && !Number.isFinite(h)) ||
          (width !== undefined && !Number.isFinite(width)) ||
          (depth !== undefined && !Number.isFinite(depth))
        ) continue;
        const targetKey = typeof parsed.targetKey === 'string' ? parsed.targetKey : undefined;
        const face = parsed.face === 'conical' || parsed.face === 'planar' ? parsed.face : undefined;
        const validSides = new Set(['top', 'bottom', 'front', 'back', 'left', 'right', 'inward', 'outward']);
        const side = typeof parsed.side === 'string' && validSides.has(parsed.side)
          ? parsed.side as DecalScaleTickEntry['side']
          : undefined;
        const rawAt = Array.isArray(parsed.at) && parsed.at.length === 2
          ? [Number(parsed.at[0]), Number(parsed.at[1])] as const
          : undefined;
        const at = rawAt && Number.isFinite(rawAt[0]) && Number.isFinite(rawAt[1]) ? rawAt : undefined;
        const rRaw = parsed.r !== undefined ? Number(parsed.r) : undefined;
        const r = rRaw !== undefined && Number.isFinite(rRaw) ? rRaw : undefined;
        const axis = parsed.axis === 'x' || parsed.axis === 'y' || parsed.axis === 'z' ? parsed.axis : undefined;
        const mappedMat = materialByKey?.get(decalKey);
        const rawColor = typeof parsed.color === 'string' ? parsed.color : doc.bodies?.[decalKey]?.color;
        const color = mappedMat
          ? (typeof parsed.color === 'string' ? parsed.color : undefined)
          : rawColor;
        const materialName = mappedMat;
        const labels = parsed.labels === 'deg' ? 'deg' : undefined;
        const customLabels = Array.isArray(parsed.customLabels) && parsed.customLabels.every((s) => typeof s === 'string' && s.trim().length > 0)
          ? (parsed.customLabels as string[])
          : undefined;
        const hasAnyLabels = Boolean(labels || customLabels?.length);
        const labelEveryRaw = parsed.labelEvery !== undefined ? Number(parsed.labelEvery) : undefined;
        const labelEvery = hasAnyLabels && labelEveryRaw !== undefined && Number.isFinite(labelEveryRaw) ? labelEveryRaw : undefined;
        const labelSizeRaw = parsed.labelSize !== undefined ? Number(parsed.labelSize) : undefined;
        const labelSize = hasAnyLabels && labelSizeRaw !== undefined && Number.isFinite(labelSizeRaw) ? labelSizeRaw : undefined;
        const labelMinRaw = parsed.labelMin !== undefined ? Number(parsed.labelMin) : undefined;
        const labelMin = labels && labelMinRaw !== undefined && Number.isFinite(labelMinRaw) ? labelMinRaw : undefined;
        const labelMaxRaw = parsed.labelMax !== undefined ? Number(parsed.labelMax) : undefined;
        const labelMax = labels && labelMaxRaw !== undefined && Number.isFinite(labelMaxRaw) ? labelMaxRaw : undefined;
        const labelDecRaw = parsed.labelDecimals !== undefined ? Number(parsed.labelDecimals) : undefined;
        const labelDecimals = labels && labelDecRaw !== undefined && Number.isInteger(labelDecRaw) && labelDecRaw >= 0 && labelDecRaw <= 3 ? labelDecRaw : undefined;
        const startRaw = parsed.start !== undefined ? Number(parsed.start) : undefined;
        const start = startRaw !== undefined && Number.isFinite(startRaw) ? startRaw : undefined;
        const spanRaw = parsed.span !== undefined ? Number(parsed.span) : undefined;
        const span = spanRaw !== undefined && Number.isFinite(spanRaw) ? spanRaw : undefined;
        const clockwise = parsed.clockwise === true ? true : undefined;
        const labelOrientation = hasAnyLabels && (parsed.labelOrientation === 'radial' || parsed.labelOrientation === 'upright')
          ? parsed.labelOrientation
          : undefined;
        const rawLabelUp = hasAnyLabels && Array.isArray(parsed.labelUp) && parsed.labelUp.length === 3
          ? [Number(parsed.labelUp[0]), Number(parsed.labelUp[1]), Number(parsed.labelUp[2])] as const
          : undefined;
        const labelUp = rawLabelUp && rawLabelUp.every(Number.isFinite) ? rawLabelUp : undefined;
        const labelRRaw = hasAnyLabels && parsed.labelR !== undefined ? Number(parsed.labelR) : undefined;
        const labelR = labelRRaw !== undefined && Number.isFinite(labelRRaw) && labelRRaw > 0 ? labelRRaw : undefined;
        decalEntries.push({
          targetNodeIdx: resolveDecalTargetNodeIdx(matMeta, decalKey, targetKey, keyToNodeIdx),
          ...(face ? { face } : {}),
          ...(side ? { side } : {}),
          ...(at ? { at } : {}),
          ...(r !== undefined ? { r } : {}),
          count,
          majorEvery,
          ...(h !== undefined ? { h } : {}),
          ...(width !== undefined ? { width } : {}),
          ...(depth !== undefined ? { depth } : {}),
          ...(start !== undefined ? { start } : {}),
          ...(span !== undefined ? { span } : {}),
          ...(clockwise ? { clockwise } : {}),
          ...(axis ? { axis } : {}),
          ...(color ? { color } : {}),
          ...(materialName ? { materialName } : {}),
          ...(labels ? { labels } : {}),
          ...(customLabels ? { customLabels } : {}),
          ...(labelEvery !== undefined ? { labelEvery } : {}),
          ...(labelSize !== undefined ? { labelSize } : {}),
          ...(labelMin !== undefined ? { labelMin } : {}),
          ...(labelMax !== undefined ? { labelMax } : {}),
          ...(labelDecimals !== undefined ? { labelDecimals } : {}),
          ...(labelOrientation ? { labelOrientation } : {}),
          ...(labelUp ? { labelUp } : {}),
          ...(labelR !== undefined ? { labelR } : {}),
        });
        for (const u of collectExclusiveUpstream(nodes, decalIdx, refCounts)) folded.add(u);
      } catch {
        // Ignore malformed metadata entries.
      }
    }
  }

  const engraveOpByNodeIdx = new Map<number, DecalScaleTickEntry>();
  let clonedBodies: Record<string, NonNullable<StudioDoc['bodies']>[string]> | null = null;
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n?.kind !== 'difference' || n.made?.command !== 'scale_ticks') continue;
    const v = n.made.values;
    const count = Number(v.count);
    const majorEvery = Number(v.majorEvery);
    const h = v.h !== undefined ? Number(v.h) : undefined;
    const width = v.width !== undefined ? Number(v.width) : undefined;
    const depth = v.depth !== undefined ? Number(v.depth) : undefined;
    if (
      !Number.isFinite(count) ||
      !Number.isFinite(majorEvery) ||
      (h !== undefined && !Number.isFinite(h)) ||
      (width !== undefined && !Number.isFinite(width)) ||
      (depth !== undefined && !Number.isFinite(depth))
    ) continue;
    const face = v.face === 'conical' || v.face === 'planar' ? v.face : undefined;
    const validSides = new Set(['top', 'bottom', 'front', 'back', 'left', 'right', 'inward', 'outward']);
    const side = typeof v.side === 'string' && validSides.has(v.side)
      ? v.side as DecalScaleTickEntry['side']
      : undefined;
    let at: readonly [number, number] | undefined;
    if (typeof v.atJson === 'string') {
      try {
        const arr = JSON.parse(v.atJson) as unknown;
        if (Array.isArray(arr) && arr.length === 2 && arr.every((x) => typeof x === 'number' && Number.isFinite(x))) {
          at = [arr[0], arr[1]];
        }
      } catch { /* ignore malformed */ }
    }
    const rVal = v.r !== undefined ? Number(v.r) : undefined;
    const r = rVal !== undefined && Number.isFinite(rVal) ? rVal : undefined;
    const startVal = v.start !== undefined ? Number(v.start) : undefined;
    const start = startVal !== undefined && Number.isFinite(startVal) ? startVal : undefined;
    const spanVal = v.span !== undefined ? Number(v.span) : undefined;
    const span = spanVal !== undefined && Number.isFinite(spanVal) ? spanVal : undefined;
    const clockwise = v.clockwise === 1 || v.clockwise === 'true' ? true : undefined;
    const axis = v.axis === 'x' || v.axis === 'y' || v.axis === 'z' ? v.axis : undefined;
    let customLabels: string[] | undefined;
    if (typeof v.labelsJson === 'string') {
      try {
        const arr = JSON.parse(v.labelsJson) as unknown;
        if (Array.isArray(arr) && arr.every((s) => typeof s === 'string' && s.trim().length > 0)) customLabels = arr as string[];
      } catch { /* ignore malformed */ }
    }
    const labelEveryVal = v.labelEvery !== undefined ? Number(v.labelEvery) : undefined;
    const labelEvery = customLabels && labelEveryVal !== undefined && Number.isFinite(labelEveryVal) ? labelEveryVal : undefined;
    const labelSizeVal = v.labelSize !== undefined ? Number(v.labelSize) : undefined;
    const labelSize = customLabels && labelSizeVal !== undefined && Number.isFinite(labelSizeVal) ? labelSizeVal : undefined;
    const labelOrientation = customLabels && (v.labelOrientation === 'radial' || v.labelOrientation === 'upright') ? v.labelOrientation : undefined;
    let labelUp: readonly [number, number, number] | undefined;
    if (customLabels && typeof v.labelUpJson === 'string') {
      try {
        const arr = JSON.parse(v.labelUpJson) as unknown;
        if (Array.isArray(arr) && arr.length === 3 && arr.every((x) => typeof x === 'number' && Number.isFinite(x))) {
          labelUp = [arr[0], arr[1], arr[2]];
        }
      } catch { /* ignore malformed */ }
    }
    const labelRVal = customLabels && v.labelR !== undefined ? Number(v.labelR) : undefined;
    const labelR = labelRVal !== undefined && Number.isFinite(labelRVal) && labelRVal > 0 ? labelRVal : undefined;
    engraveOpByNodeIdx.set(i, {
      ...(face ? { face } : {}),
      ...(side ? { side } : {}),
      ...(at ? { at } : {}),
      ...(r !== undefined ? { r } : {}),
      count,
      majorEvery,
      ...(h !== undefined ? { h } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(depth !== undefined ? { depth } : {}),
      ...(start !== undefined ? { start } : {}),
      ...(span !== undefined ? { span } : {}),
      ...(clockwise ? { clockwise } : {}),
      ...(axis ? { axis } : {}),
      ...(customLabels ? { customLabels } : {}),
      ...(labelEvery !== undefined ? { labelEvery } : {}),
      ...(labelSize !== undefined ? { labelSize } : {}),
      ...(labelOrientation ? { labelOrientation } : {}),
      ...(labelUp ? { labelUp } : {}),
      ...(labelR !== undefined ? { labelR } : {}),
    });
    for (const u of collectExclusiveUpstream(nodes, n.tool.node, refCounts)) folded.add(u);
    // Alias the engraved body's terminal name/color/material onto the host parent node so decompile preserves its ID.
    let termIdx = i;
    const seen = new Set<number>([termIdx]);
    while (consumers[termIdx]?.length === 1) {
      const next = consumers[termIdx][0];
      if (seen.has(next)) break;
      const nextNode = nodes[next];
      if (!nextNode || (nextNode.kind !== 'translate' && nextNode.kind !== 'rotate')) break;
      seen.add(next);
      termIdx = next;
    }
    const termKey = bodyKey({ node: termIdx, side: 'solid' }, nodes);
    const parentKey = bodyKey({ node: n.parent.node, side: n.parent.side ?? 'solid' }, nodes);
    const srcBody = doc.bodies?.[termKey];
    if (srcBody && !doc.bodies?.[parentKey]) {
      clonedBodies = clonedBodies ?? { ...(doc.bodies ?? {}) };
      clonedBodies[parentKey] = { ...srcBody };
    }
    const srcMat = materialByKey?.get(termKey);
    if (srcMat && materialByKey && !materialByKey.has(parentKey)) {
      materialByKey.set(parentKey, srcMat);
    }
  }

  return {
    ctx: { decalEntries, textDecalEntries, engraveOpByNodeIdx },
    doc: clonedBodies ? { ...doc, bodies: clonedBodies } : doc,
    folded,
  };
}

export function tryEmitEngraveScaleTicks(
  nodeIdx: number,
  node: ModelNode,
  scaleCtx: DecompiledScaleTicksContext,
  bodyIdOfNode: Map<number, string>,
  tf: DecompileTransformContext,
  lines: string[],
): boolean {
  if (node.kind !== 'difference') return false;
  const spec = scaleCtx.engraveOpByNodeIdx.get(nodeIdx);
  if (!spec) return false;
  const parentId = bodyIdOfNode.get(node.parent.node);
  if (!parentId) return false;
  lines.push(formatScaleTicksLine(parentId, spec, 'engrave'));
  bodyIdOfNode.set(nodeIdx, parentId);
  tf.emitTrailingTransformIfNeeded(parentId, nodeIdx, lines);
  return true;
}

export function flushDecalScaleTicks(
  scaleCtx: DecompiledScaleTicksContext,
  bodyIdOfNode: ReadonlyMap<number, string>,
  lines: string[],
): void {
  for (const entry of scaleCtx.decalEntries) {
    if (entry.targetNodeIdx === undefined) continue;
    const targetId = bodyIdOfNode.get(entry.targetNodeIdx);
    if (!targetId) continue;
    lines.push(formatScaleTicksLine(targetId, entry, 'decal'));
  }
  for (const entry of scaleCtx.textDecalEntries) {
    if (entry.targetNodeIdx === undefined) continue;
    const targetId = bodyIdOfNode.get(entry.targetNodeIdx);
    if (!targetId) continue;
    lines.push(formatTextDecalLine(targetId, entry));
  }
}
