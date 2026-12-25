// Associative parametric Sketch Offset engine: creates, edits, removes, and re-evaluates `SketchOffsetSpec`
// relations on active 2D sketch drafts (`SketchState`) and saved document `SketchNode`s.
import { resolveDim, type Dim } from '../doc/dim';
import type { SketchOffsetCornerStyle, SketchOffsetSide, SketchOffsetSpec } from '../doc/sketchTypes';
import type { SketchNode } from '../doc/nodeTypes';
import { refusal } from '../engine/refusal';
import { sidesOf, withIds } from './entityIds';
import { loopOf, openProfileOf, profileOf } from './loops';
import { offsetShapes, type OffsetShapesOptions, type SketchOffsetErrorCode } from './offset';
import { xyPlane } from './plane';
import { arcOf } from './profile';
import type { SketchShape } from './types';

export interface ResolvedOffsetValues {
  distance: number;
  instances: number;
  side: SketchOffsetSide;
  cornerStyle: SketchOffsetCornerStyle;
  symmetric: boolean;
}

export type AddOrUpdateOffsetResult =
  | {
      ok: true;
      shapes: SketchShape[];
      offsets: SketchOffsetSpec[];
      offset: SketchOffsetSpec;
      offsetSeq: number;
    }
  | {
      ok: false;
      code: SketchOffsetErrorCode | 'PARAMETER_UNKNOWN';
      error: string;
      offsetId?: string;
      instance?: number;
    };

export type SyncOffsetsResult =
  | {
      ok: true;
      shapes: SketchShape[];
      offsets: SketchOffsetSpec[] | undefined;
    }
  | {
      ok: false;
      code: SketchOffsetErrorCode | 'PARAMETER_UNKNOWN';
      error: string;
      offsetId: string;
      instance?: number;
    };

const MAX_OFFSET_INSTANCES = 64;

/** Resolve a `SketchOffsetSpec`'s distance & instances (`Dim`) against document `parameters`. */
export function resolveOffsetSpecValues(
  spec: Pick<SketchOffsetSpec, 'distance' | 'instances' | 'side' | 'cornerStyle' | 'symmetric'>,
  parameters: Readonly<Record<string, number>> = EMPTY_PARAMS,
):
  | ({ ok: true } & ResolvedOffsetValues)
  | { ok: false; code: SketchOffsetErrorCode | 'PARAMETER_UNKNOWN'; error: string } {
  const distance = resolveDim(spec.distance, parameters);
  if (distance === null || !Number.isFinite(distance)) {
    return {
      ok: false,
      code: typeof spec.distance === 'object' ? 'PARAMETER_UNKNOWN' : 'OFFSET_INVALID_INPUT',
      error: 'Offset distance must resolve to a finite number greater than zero.',
    };
  }
  if (distance <= 0) {
    return {
      ok: false,
      code: distance === 0 ? 'OFFSET_ZERO_DISTANCE' : 'OFFSET_INVALID_INPUT',
      error: 'Enter an Offset distance greater than zero.',
    };
  }
  let instances = 1;
  if (spec.instances !== undefined) {
    const rawCount = resolveDim(spec.instances, parameters);
    if (rawCount === null || !Number.isFinite(rawCount)) {
      return {
        ok: false,
        code: typeof spec.instances === 'object' ? 'PARAMETER_UNKNOWN' : 'OFFSET_INVALID_COUNT',
        error: 'Offset instances must resolve to a whole number from 1 to 64.',
      };
    }
    const rounded = Math.round(rawCount);
    if (Math.abs(rawCount - rounded) > 1e-9 || rounded < 1 || rounded > MAX_OFFSET_INSTANCES) {
      return {
        ok: false,
        code: 'OFFSET_INVALID_COUNT',
        error: `Offset instances must be a whole number from 1 to ${MAX_OFFSET_INSTANCES}.`,
      };
    }
    instances = rounded;
  }
  return {
    ok: true,
    distance,
    instances,
    side: spec.side,
    cornerStyle: spec.cornerStyle ?? 'miter',
    symmetric: Boolean(spec.symmetric),
  };
}

/** True when any offset relation in the sketch generates >1 concentric loop (allowing even-odd nested wall regions). */
export function hasMultiInstanceOffset(
  offsets: readonly SketchOffsetSpec[] | undefined,
  parameters: Readonly<Record<string, number>> = EMPTY_PARAMS,
): boolean {
  if (!offsets?.length) return false;
  for (const spec of offsets) {
    if (spec.symmetric) return true;
    const resolved = spec.instances !== undefined ? resolveDim(spec.instances, parameters) : 1;
    if (resolved !== null && Math.round(resolved) > 1) return true;
    if (resolved === null && spec.instances !== undefined) return true;
  }
  return false;
}

const EMPTY_OFFSETS: readonly SketchOffsetSpec[] = [];
const EMPTY_IDS: readonly string[] = [];
const EMPTY_TAGS: readonly (readonly string[])[] = [];
const EMPTY_PARAMS: Readonly<Record<string, number>> = {};
const EMPTY_PLANE_FIELDS: Partial<SketchNode> = {};
const ERR_INVALID_OFFSET_TARGET = {
  ok: false as const,
  code: 'OFFSET_INVALID_INPUT' as const,
  error: 'Select a closed outline or open chain to offset.',
};

/** Next monotonic offset relation ID (`off1`, `off2`, ...), never reusing IDs retired earlier in `offsetSeq`. */
export function nextOffsetId(
  offsets: readonly SketchOffsetSpec[] | undefined,
  offsetSeq = 0,
): { id: string; seq: number } {
  let max = Number.isInteger(offsetSeq) && offsetSeq > 0 ? offsetSeq : 0;
  for (const o of offsets ?? EMPTY_OFFSETS) {
    const m = /^off(\d+)$/.exec(o.id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  const next = max + 1;
  return { id: `off${next}`, seq: next };
}

function highestEntityIndex(shapes: readonly SketchShape[], specs: readonly SketchOffsetSpec[], extraUsed?: ReadonlySet<string>): number {
  let max = 0;
  const take = (id: string) => {
    const m = /^e(\d+)$/.exec(id);
    if (m) max = Math.max(max, Number(m[1]));
  };
  for (const s of shapes) for (const id of s.ids ?? EMPTY_IDS) take(id);
  for (const spec of specs) for (const list of spec.tags ?? EMPTY_TAGS) for (const id of list) take(id);
  if (extraUsed) for (const id of extraUsed) take(id);
  return max;
}

function collectUsedIds(shapes: readonly SketchShape[], excludeOffsetId?: string): Set<string> {
  const used = new Set<string>();
  for (const s of shapes) {
    if (excludeOffsetId && s.offsetOf === excludeOffsetId) continue;
    for (const id of s.ids ?? EMPTY_IDS) used.add(id);
  }
  return used;
}

const FILLET_EPS = 1e-6;
const FILLET_CLEAN_ZERO = 1e-12;

function cleanCoord(v: number): number {
  return Math.abs(v) < FILLET_CLEAN_ZERO ? 0 : v;
}

function signedArea2D(pts: readonly [number, number][]): number {
  if (pts.length < 3) return 0;
  let acc = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    acc += a[0] * b[1] - b[0] * a[1];
  }
  return 0.5 * acc;
}

/**
 * Re-applies exact analytic circular corner fillets from a previously filleted derived offset shape
 * onto a freshly recomputed straight-sided offset contour when the upstream source contour resizes (#5482).
 * Degrades cleanly to `nextShape` whenever a corner radius no longer fits the resized contour.
 */
function reapplyCornerFilletsToOffsetShape(
  prevShape: SketchShape | undefined,
  nextShape: SketchShape,
): SketchShape {
  if (!prevShape || prevShape.kind !== 'polygon' || !prevShape.closed) return nextShape;
  if (prevShape.beziers?.some(Boolean)) return nextShape;
  const prevBulges = prevShape.bulges;
  if (!prevBulges || !prevBulges.some(b => Number.isFinite(b) && Math.abs(b) > 1e-9)) return nextShape;

  let basePts: [number, number][];
  if (nextShape.kind === 'rectangle') {
    const loX = Math.min(nextShape.a[0], nextShape.b[0]);
    const hiX = Math.max(nextShape.a[0], nextShape.b[0]);
    const loY = Math.min(nextShape.a[1], nextShape.b[1]);
    const hiY = Math.max(nextShape.a[1], nextShape.b[1]);
    basePts = [[loX, loY], [hiX, loY], [hiX, hiY], [loX, hiY]];
  } else if (
    nextShape.kind === 'polygon'
    && nextShape.closed
    && !(nextShape.bulges?.some(b => Number.isFinite(b) && Math.abs(b) > 1e-9))
    && !(nextShape.beziers?.some(Boolean))
  ) {
    basePts = nextShape.points.map(p => [p[0], p[1]]);
  } else {
    return nextShape;
  }

  const n = basePts.length;
  const prevPts = prevShape.points;
  const m = prevPts.length;
  if (n < 3 || m <= n) return nextShape;

  const lineIndices: number[] = [];
  let arcCount = 0;
  for (let i = 0; i < m; i++) {
    const b = prevBulges[i] ?? 0;
    if (Math.abs(b) > 1e-9) {
      arcCount++;
      const nextB = prevBulges[(i + 1) % m] ?? 0;
      if (Math.abs(nextB) > 1e-9) return nextShape;
    } else {
      lineIndices.push(i);
    }
  }
  if (arcCount === 0 || lineIndices.length !== n) return nextShape;

  const lineDirs: [number, number][] = [];
  const cornerRadii = new Array<number>(n).fill(0);
  for (let j = 0; j < n; j++) {
    const li = lineIndices[j];
    const nextIdx = (li + 1) % m;
    const dx = prevPts[nextIdx][0] - prevPts[li][0];
    const dy = prevPts[nextIdx][1] - prevPts[li][1];
    const edgeLen = Math.hypot(dx, dy);
    if (!(edgeLen > FILLET_EPS)) return nextShape;
    lineDirs.push([dx / edgeLen, dy / edgeLen]);
    const nextB = prevBulges[nextIdx] ?? 0;
    if (Math.abs(nextB) > 1e-9) {
      const arc = arcOf(prevPts[nextIdx], prevPts[(nextIdx + 1) % m], nextB);
      if (!arc || !(arc.radius > FILLET_EPS) || !Number.isFinite(arc.radius)) return nextShape;
      cornerRadii[(j + 1) % n] = arc.radius;
    }
  }

  const existArea = signedArea2D(prevPts);
  const baseArea = signedArea2D(basePts);
  const oriented: [number, number][] = (existArea * baseArea < 0 ? [...basePts].reverse() : [...basePts])
    .map(p => [p[0], p[1]]);

  let bestShift = 0;
  let bestScore = -Infinity;
  for (let shift = 0; shift < n; shift++) {
    let score = 0;
    for (let j = 0; j < n; j++) {
      const a = oriented[(j + shift) % n];
      const b = oriented[(j + shift + 1) % n];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const edgeLen = Math.hypot(dx, dy);
      if (!(edgeLen > FILLET_EPS)) return nextShape;
      score += (dx / edgeLen) * lineDirs[j][0] + (dy / edgeLen) * lineDirs[j][1];
    }
    if (score > bestScore) {
      bestScore = score;
      bestShift = shift;
    }
  }
  if (!(bestScore > n * 0.5)) return nextShape;

  const aligned: [number, number][] = Array.from({ length: n }, (_, j) => oriented[(j + bestShift) % n]);
  const setbacks = new Array<number>(n).fill(0);
  const t1s: ([number, number] | null)[] = new Array(n).fill(null);
  const t2s: ([number, number] | null)[] = new Array(n).fill(null);
  const cornerBulges = new Array<number>(n).fill(0);

  for (let c = 0; c < n; c++) {
    const r = cornerRadii[c];
    if (!(r > 0)) continue;
    const prev = aligned[(c - 1 + n) % n];
    const curr = aligned[c];
    const next = aligned[(c + 1) % n];
    const dInX = prev[0] - curr[0];
    const dInY = prev[1] - curr[1];
    const dOutX = next[0] - curr[0];
    const dOutY = next[1] - curr[1];
    const lIn = Math.hypot(dInX, dInY);
    const lOut = Math.hypot(dOutX, dOutY);
    if (!(lIn > FILLET_EPS && lOut > FILLET_EPS)) return nextShape;
    const uInX = dInX / lIn;
    const uInY = dInY / lIn;
    const uOutX = dOutX / lOut;
    const uOutY = dOutY / lOut;
    const cosTheta = Math.max(-1, Math.min(1, uInX * uOutX + uInY * uOutY));
    const theta = Math.acos(cosTheta);
    if (!(theta > 1e-3 && Math.PI - theta > 1e-3)) return nextShape;
    const half = theta / 2;
    const t = r / Math.tan(half);
    const bisX = uInX + uOutX;
    const bisY = uInY + uOutY;
    const bisLen = Math.hypot(bisX, bisY);
    if (!(bisLen > FILLET_EPS)) return nextShape;
    const centerDist = r / Math.sin(half);
    const cx = curr[0] + (bisX / bisLen) * centerDist;
    const cy = curr[1] + (bisY / bisLen) * centerDist;
    const t1: [number, number] = [cleanCoord(curr[0] + uInX * t), cleanCoord(curr[1] + uInY * t)];
    const t2: [number, number] = [cleanCoord(curr[0] + uOutX * t), cleanCoord(curr[1] + uOutY * t)];
    const crossVal = (t1[0] - cx) * (t2[1] - cy) - (t1[1] - cy) * (t2[0] - cx);
    const signedSweep = (crossVal >= 0 ? 1 : -1) * (Math.PI - theta);
    setbacks[c] = t;
    t1s[c] = t1;
    t2s[c] = t2;
    cornerBulges[c] = Math.tan(signedSweep / 4);
  }

  for (let j = 0; j < n; j++) {
    const a = aligned[j];
    const b = aligned[(j + 1) % n];
    const edgeLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!(setbacks[j] + setbacks[(j + 1) % n] < edgeLen - FILLET_EPS)) return nextShape;
  }

  const rebuiltPoints: [number, number][] = [];
  const rebuiltBulges: number[] = [];
  for (let j = 0; j < n; j++) {
    const ls = t2s[j] ?? [cleanCoord(aligned[j][0]), cleanCoord(aligned[j][1])];
    rebuiltPoints.push(ls);
    rebuiltBulges.push(0);
    const c = (j + 1) % n;
    if (cornerRadii[c] > 0) {
      rebuiltPoints.push(t1s[c]!);
      rebuiltBulges.push(cornerBulges[c]);
    }
  }

  if (Math.abs(prevBulges[0] ?? 0) > 1e-9) {
    rebuiltPoints.unshift(rebuiltPoints.pop()!);
    rebuiltBulges.unshift(rebuiltBulges.pop()!);
  }
  if (rebuiltPoints.length !== m) return nextShape;
  return { kind: 'polygon', points: rebuiltPoints, bulges: rebuiltBulges, closed: true };
}

function assignCopyIds(
  spec: SketchOffsetSpec,
  generated: readonly SketchShape[],
  allBaseShapes: readonly SketchShape[],
  allSpecs: readonly SketchOffsetSpec[],
  usedIds: Set<string>,
  prevDerived?: readonly SketchShape[],
): { shapes: SketchShape[]; tags: string[][] } {
  let nextNum = highestEntityIndex(allBaseShapes, allSpecs, usedIds) + 1;
  const nextTag = (): string => {
    while (usedIds.has(`e${nextNum}`)) nextNum++;
    const tag = `e${nextNum}`;
    nextNum++;
    usedIds.add(tag);
    return tag;
  };

  const outShapes: SketchShape[] = [];
  const tags: string[][] = [];
  const prevTags = spec.tags ?? EMPTY_TAGS;

  for (let k = 0; k < generated.length; k++) {
    const g = generated[k];
    const needed = sidesOf(g);
    const prevIds = prevDerived?.[k]?.ids;
    const existing = prevIds && prevIds.length === needed ? prevIds : prevTags[k];
    let copyIds: string[];
    if (
      existing &&
      existing.length === needed &&
      new Set(existing).size === needed &&
      existing.every(id => !usedIds.has(id))
    ) {
      copyIds = [...existing];
      for (const id of copyIds) usedIds.add(id);
    } else {
      copyIds = [];
      for (let i = 0; i < needed; i++) copyIds.push(nextTag());
    }
    tags.push(copyIds);
    outShapes.push({ ...g, ids: copyIds, offsetOf: spec.id });
  }
  return { shapes: outShapes, tags };
}

function sourceShapeKey(shape: SketchShape, indexInList: number): string {
  return shape.ids?.[0] ?? `outline:${indexInList}`;
}

function findSourceShape(
  shapes: readonly SketchShape[],
  sourceKey: string,
  excludeOffsetId: string,
): { shape: SketchShape; index: number } | undefined {
  for (let i = 0; i < shapes.length; i++) {
    const s = shapes[i];
    if (s.offsetOf === excludeOffsetId) continue;
    if (s.ids?.[0] === sourceKey) return { shape: s, index: i };
  }
  // Closed loops re-packed into `regions`/`holes` or normalized `min->max` rectangles can
  // start at a rotated/reversed corner while preserving the original side IDs in `shape.ids`.
  for (let i = 0; i < shapes.length; i++) {
    const s = shapes[i];
    if (s.offsetOf === excludeOffsetId) continue;
    if (s.ids?.includes(sourceKey)) return { shape: s, index: i };
  }
  if (sourceKey.startsWith('outline:')) {
    const idx = Number(sourceKey.slice('outline:'.length));
    if (Number.isInteger(idx) && idx >= 0 && idx < shapes.length && shapes[idx].offsetOf !== excludeOffsetId) {
      return { shape: shapes[idx], index: idx };
    }
  }
  return undefined;
}

/**
 * Evaluates all `offsets` against the current `shapes` and `parameters`, updating derived offset shapes
 * associatively in-place while preserving persistent side tags across parameter & source geometry updates.
 */
export function syncSketchOffsets(
  inputShapes: readonly SketchShape[],
  offsets: readonly SketchOffsetSpec[] | undefined,
  parameters: Readonly<Record<string, number>> = EMPTY_PARAMS,
  options?: { pruneMissingSources?: boolean; skipProfileCheck?: boolean },
): SyncOffsetsResult {
  if (!offsets?.length) {
    return { ok: true, shapes: [...inputShapes], offsets: undefined };
  }

  let currentShapes = inputShapes.map(s => ({ ...s }));
  const nextOffsets: SketchOffsetSpec[] = [];
  const activeIds = new Set(offsets.map(o => o.id));
  // Remove orphaned derived shapes whose spec ID no longer exists in `offsets`.
  currentShapes = currentShapes.filter(s => !s.offsetOf || activeIds.has(s.offsetOf));

  for (const spec of offsets) {
    const found = findSourceShape(currentShapes, spec.source, spec.id);
    if (!found) {
      if (options?.pruneMissingSources) {
        currentShapes = currentShapes.filter(s => s.offsetOf !== spec.id);
        continue;
      }
      return {
        ok: false,
        code: 'OFFSET_INVALID_INPUT',
        error: `Source contour "${spec.source}" for sketch offset ${spec.id} was removed.`,
        offsetId: spec.id,
      };
    }

    const vals = resolveOffsetSpecValues(spec, parameters);
    if (!vals.ok) {
      return { ok: false, code: vals.code, error: vals.error, offsetId: spec.id };
    }

    const offsetRes = offsetShapes(found.shape, vals);
    if (!offsetRes.ok) {
      return {
        ok: false,
        code: offsetRes.code,
        error: offsetRes.error,
        offsetId: spec.id,
        ...(offsetRes.instance !== undefined ? { instance: offsetRes.instance } : {}),
      };
    }

    const prevDerived = currentShapes.filter(s => s.offsetOf === spec.id);
    const firstOldIdx = currentShapes.findIndex(s => s.offsetOf === spec.id);
    const withoutOld = currentShapes.filter(s => s.offsetOf !== spec.id);
    const insertAt = firstOldIdx >= 0
      ? Math.min(firstOldIdx, withoutOld.length)
      : Math.min(found.index + 1, withoutOld.length);

    const usedIds = collectUsedIds(withoutOld);
    const filletedCopies = offsetRes.shapes.map((sh, k) => reapplyCornerFilletsToOffsetShape(prevDerived[k], sh));
    const { shapes: taggedCopies, tags } = assignCopyIds(spec, filletedCopies, withoutOld, nextOffsets, usedIds, prevDerived);
    // Preserve construction flag if ALL prior derived copies of this offset were marked as construction.
    const preserveConstruction = prevDerived.length > 0 && prevDerived.every(s => s.construction === true);
    const normalizedCopies = preserveConstruction
      ? taggedCopies.map(s => ({ ...s, construction: true as const }))
      : taggedCopies;

    withoutOld.splice(insertAt, 0, ...normalizedCopies);
    currentShapes = withoutOld;
    nextOffsets.push({
      id: spec.id,
      source: spec.source,
      distance: spec.distance,
      ...(spec.instances !== undefined ? { instances: spec.instances } : {}),
      side: spec.side,
      ...(spec.cornerStyle ? { cornerStyle: spec.cornerStyle } : {}),
      ...(spec.symmetric ? { symmetric: true } : {}),
      tags,
    });
  }

  // Validate combined closed sketch loop arrangement when no open non-construction curves remain.
  if (!options?.skipProfileCheck) {
    const modelShapes = currentShapes.filter(s => !s.construction && s.kind !== 'bezier' && s.kind !== 'text' && s.kind !== 'equation-curve');
    const hasOpen = modelShapes.some(s => s.kind === 'polygon' && !s.closed);
    if (!hasOpen && modelShapes.length > 0) {
      const checked = profileOf(modelShapes, parameters, {
        allowNested: hasMultiInstanceOffset(nextOffsets, parameters),
      });
      if ('error' in checked) {
        return {
          ok: false,
          code: 'OFFSET_SELF_INTERSECTION',
          error: checked.error,
          offsetId: nextOffsets[nextOffsets.length - 1]?.id ?? offsets[0].id,
        };
      }
    }
  }

  return {
    ok: true,
    shapes: currentShapes,
    offsets: nextOffsets.length ? nextOffsets : undefined,
  };
}

export interface AddSketchOffsetInput {
  distance: Dim;
  instances?: Dim;
  side: SketchOffsetSide;
  cornerStyle?: SketchOffsetCornerStyle;
  symmetric?: boolean;
}

/**
 * Adds a new associative offset relation (`SketchOffsetSpec`) targeting `shapes[targetIndex]`,
 * assigning stable IDs to both the source shape (if needed) and every generated offset copy.
 */
export function addSketchOffset(
  inputShapes: readonly SketchShape[],
  existingOffsets: readonly SketchOffsetSpec[] | undefined,
  offsetSeq: number | undefined,
  targetIndex: number,
  input: AddSketchOffsetInput,
  parameters: Readonly<Record<string, number>> = EMPTY_PARAMS,
  options?: { skipProfileCheck?: boolean },
): AddOrUpdateOffsetResult {
  if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= inputShapes.length) {
    return ERR_INVALID_OFFSET_TARGET;
  }

  const shapesWithIds = withIds([...inputShapes]);
  const target = shapesWithIds[targetIndex];
  const { id, seq } = nextOffsetId(existingOffsets, offsetSeq);
  const spec: SketchOffsetSpec = {
    id,
    source: sourceShapeKey(target, targetIndex),
    distance: input.distance,
    ...(input.instances !== undefined ? { instances: input.instances } : {}),
    side: input.side,
    ...(input.cornerStyle && input.cornerStyle !== 'miter' ? { cornerStyle: input.cornerStyle } : {}),
    ...(input.symmetric ? { symmetric: true } : {}),
  };

  const nextOffsets = [...(existingOffsets ?? EMPTY_OFFSETS), spec];
  const synced = syncSketchOffsets(shapesWithIds, nextOffsets, parameters, { skipProfileCheck: options?.skipProfileCheck });
  if (!synced.ok) return synced;

  const created = synced.offsets!.find(o => o.id === id)!;
  return {
    ok: true,
    shapes: synced.shapes,
    offsets: synced.offsets!,
    offset: created,
    offsetSeq: seq,
  };
}

export interface UpdateSketchOffsetPatch {
  distance?: Dim;
  instances?: Dim | undefined;
  side?: SketchOffsetSide;
  cornerStyle?: SketchOffsetCornerStyle;
  symmetric?: boolean;
}

/** Edits one existing `SketchOffsetSpec` cleanly and updates all of its derived offset shapes in one step. */
export function updateSketchOffset(
  inputShapes: readonly SketchShape[],
  existingOffsets: readonly SketchOffsetSpec[] | undefined,
  offsetId: string,
  patch: UpdateSketchOffsetPatch,
  parameters: Readonly<Record<string, number>> = EMPTY_PARAMS,
  options?: { offsetSeq?: number; skipProfileCheck?: boolean },
): AddOrUpdateOffsetResult {
  const list = existingOffsets ?? EMPTY_OFFSETS;
  const idx = list.findIndex(o => o.id === offsetId);
  if (idx < 0) {
    return { ok: false, code: 'OFFSET_INVALID_INPUT', error: `Sketch offset ${offsetId} was not found.` };
  }
  const cur = list[idx];
  const updatedSpec: SketchOffsetSpec = {
    ...cur,
    ...(patch.distance !== undefined ? { distance: patch.distance } : {}),
    ...(Object.hasOwn(patch, 'instances')
      ? (patch.instances === undefined ? {} : { instances: patch.instances })
      : (cur.instances !== undefined ? { instances: cur.instances } : {})),
    ...(patch.side !== undefined ? { side: patch.side } : {}),
    ...(patch.cornerStyle !== undefined
      ? (patch.cornerStyle === 'miter' ? {} : { cornerStyle: patch.cornerStyle })
      : (cur.cornerStyle ? { cornerStyle: cur.cornerStyle } : {})),
    ...(patch.symmetric !== undefined
      ? (patch.symmetric ? { symmetric: true } : {})
      : (cur.symmetric ? { symmetric: true } : {})),
  };
  if (Object.hasOwn(patch, 'instances') && patch.instances === undefined) delete updatedSpec.instances;
  if (patch.cornerStyle === 'miter') delete updatedSpec.cornerStyle;
  if (patch.symmetric === false) delete updatedSpec.symmetric;

  const nextOffsets = list.map((o, i) => (i === idx ? updatedSpec : o));
  const synced = syncSketchOffsets(inputShapes, nextOffsets, parameters, { skipProfileCheck: options?.skipProfileCheck });
  if (!synced.ok) return synced;

  const finalSpec = synced.offsets!.find(o => o.id === offsetId)!;
  const maxSeq = Math.max(options?.offsetSeq ?? 0, ...synced.offsets!.map(o => Number(/^off(\d+)$/.exec(o.id)?.[1] ?? 0)));
  return {
    ok: true,
    shapes: synced.shapes,
    offsets: synced.offsets!,
    offset: finalSpec,
    offsetSeq: maxSeq,
  };
}

/** Deletes an offset relation (and either removes its derived contours or keeps them as independent geometry). */
export function removeSketchOffset(
  inputShapes: readonly SketchShape[],
  existingOffsets: readonly SketchOffsetSpec[] | undefined,
  offsetId: string,
  options?: { keepGeometry?: boolean },
): { shapes: SketchShape[]; offsets: SketchOffsetSpec[] | undefined } {
  const nextOffsets = (existingOffsets ?? EMPTY_OFFSETS).filter(o => o.id !== offsetId);
  const shapes = options?.keepGeometry
    ? inputShapes.map(s => {
        if (s.offsetOf !== offsetId) return s;
        const rest = { ...s };
        delete rest.offsetOf;
        return rest;
      })
    : inputShapes.filter(s => s.offsetOf !== offsetId);
  return {
    shapes,
    offsets: nextOffsets.length ? nextOffsets : undefined,
  };
}

/** Marks shapes belonging to `offsets` (`spec.tags`) with `offsetOf` when reopening a stored `SketchNode`. */
export function tagReopenedOffsetShapes(
  shapes: readonly SketchShape[],
  offsets: readonly SketchOffsetSpec[] | undefined,
): SketchShape[] {
  if (!offsets?.length) return [...shapes];
  const tagToOffset = new Map<string, string>();
  for (const spec of offsets) {
    for (const tagList of spec.tags ?? EMPTY_TAGS) {
      for (const id of tagList) {
        if (id) tagToOffset.set(id, spec.id);
      }
    }
  }
  if (!tagToOffset.size) return [...shapes];
  return shapes.map(s => {
    let owner: string | undefined;
    for (const id of s.ids ?? EMPTY_IDS) {
      owner = tagToOffset.get(id);
      if (owner) break;
    }
    if (!owner || s.offsetOf === owner) return s;
    return { ...s, offsetOf: owner };
  });
}

function nodePlaneFields(node: SketchNode): Partial<SketchNode> {
  if (node.planeRef !== undefined) return { planeRef: node.planeRef };
  if (node.plane !== undefined) return { plane: node.plane };
  if (node.on !== undefined) return { on: node.on };
  return EMPTY_PLANE_FIELDS;
}

/**
 * Re-evaluates a stored `SketchNode` that has `offsets` using concrete extracted `shapes` and `parameters`.
 * Preserves metadata (`id`, `name`, plane placement, construction shapes, references, and `offsets`).
 */
export function rebuildSketchNodeWithOffsets(
  resolvedBaseNode: SketchNode,
  extractedShapes: readonly SketchShape[],
  offsets: readonly SketchOffsetSpec[],
  parameters: Readonly<Record<string, number>> = EMPTY_PARAMS,
  options?: { preserveOffsets?: readonly SketchOffsetSpec[]; sketchIndex?: number },
): SketchNode {
  const marked = tagReopenedOffsetShapes(extractedShapes, offsets);
  const synced = syncSketchOffsets(marked, offsets, parameters, { skipProfileCheck: true });
  if (!synced.ok) {
    const prefix = options?.sketchIndex !== undefined ? `Sketch ${options.sketchIndex + 1}: ` : '';
    const code = synced.code === 'PARAMETER_UNKNOWN' ? 'PARAMETER_UNKNOWN' : 'VALUE';
    throw refusal(code, `${prefix}${synced.error}`);
  }

  const allShapes = synced.shapes;
  const construction = allShapes.filter(s => s.construction);
  const activeShapes = allShapes.filter(s => !s.construction);
  const hasOpen = activeShapes.some(s => (s.kind === 'polygon' && !s.closed) || s.kind === 'bezier');

  let rebuilt: SketchNode;
  if (hasOpen) {
    const plane = resolvedBaseNode.plane
      ? {
          origin: resolvedBaseNode.plane.origin as [number, number, number],
          normal: resolvedBaseNode.plane.normal as [number, number, number],
          xAxis: resolvedBaseNode.plane.xAxis as [number, number, number],
        }
      : xyPlane();
    const res = openProfileOf(activeShapes, plane, parameters);
    if ('error' in res) {
      const prefix = options?.sketchIndex !== undefined ? `Sketch ${options.sketchIndex + 1}: ` : '';
      throw refusal('VALUE', `${prefix}${res.error}`);
    }
    rebuilt = res.node;
  } else {
    const res = profileOf(activeShapes, parameters, {
      allowNested: hasMultiInstanceOffset(synced.offsets ?? offsets, parameters),
    });
    if ('error' in res) {
      const prefix = options?.sketchIndex !== undefined ? `Sketch ${options.sketchIndex + 1}: ` : '';
      throw refusal('VALUE', `${prefix}${res.error}`);
    }
    rebuilt = res.node;
  }

  const keptOffsets = (options?.preserveOffsets ?? synced.offsets ?? offsets).map((o, idx) => ({
    ...o,
    ...(synced.offsets?.[idx]?.tags ? { tags: synced.offsets[idx].tags } : {}),
  }));

  const cleanedConstruction = construction.map(s => {
    const rest = { ...s };
    delete rest.offsetOf;
    return rest;
  });

  const extraMeta = resolvedBaseNode as SketchNode & { id?: string; name?: string; suppressed?: boolean };
  const out: SketchNode = {
    ...rebuilt,
    ...nodePlaneFields(resolvedBaseNode),
    ...(extraMeta.id !== undefined ? { id: extraMeta.id } : {}),
    ...(extraMeta.name !== undefined ? { name: extraMeta.name } : {}),
    ...(extraMeta.suppressed !== undefined ? { suppressed: extraMeta.suppressed } : {}),
    ...(resolvedBaseNode.references?.length ? { references: resolvedBaseNode.references } : {}),
    ...(resolvedBaseNode.texts?.length ? { texts: resolvedBaseNode.texts } : {}),
    ...(resolvedBaseNode.projectedRefs?.length ? { projectedRefs: resolvedBaseNode.projectedRefs } : {}),
    ...(resolvedBaseNode.patterns?.length ? { patterns: resolvedBaseNode.patterns } : {}),
    ...(cleanedConstruction.length ? { construction: cleanedConstruction } : {}),
    ...(keptOffsets.length ? { offsets: keptOffsets } : {}),
    ...(resolvedBaseNode.offsetSeq !== undefined ? { offsetSeq: resolvedBaseNode.offsetSeq } : {}),
  } as SketchNode;

  // Ensure open nodes store loop shapes cleanly when serialized back to StudioDoc.
  if (out.profile === 'loop' && out.closed === false && activeShapes[0]?.kind === 'polygon') {
    const loop = loopOf(out, parameters);
    if (!loop.length) return out;
  }
  return out;
}

export type { OffsetShapesOptions };
