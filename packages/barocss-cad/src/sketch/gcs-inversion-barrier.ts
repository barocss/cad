// Sketch Dimension Inversion ("Inside-Out Flip") Prevention Barrier (#3483).
//
// Extracts signed half-plane, corner triangle-orientation, axis-order, and closed-loop signed-area
// barriers from the initial sketch configuration, provides analytic barrier gradients for LM
// solving, and computes adaptive homotopy continuation schedules for large single-dimension edits
// (e.g., 80 mm -> 5 mm) so closed sketch loops never turn inside-out.

import type { GcsConstraint2, GcsSketch2 } from './gcs-2d.js';

export type GcsOrientationBarrier2 =
  | {
      readonly id: string;
      readonly kind: 'triangle-orientation';
      readonly pointA: string;
      readonly pointB: string;
      readonly pointC: string;
      /** Desired sign of cross(B - A, C - A): +1 (CCW) or -1 (CW). */
      readonly sign: 1 | -1;
      readonly scale?: number;
    }
  | {
      readonly id: string;
      readonly kind: 'half-plane';
      readonly pointId: string;
      readonly lineStartPointId: string;
      readonly lineEndPointId: string;
      /** Desired sign of cross(lineEnd - lineStart, point - lineStart): +1 (left) or -1 (right). */
      readonly sign: 1 | -1;
      readonly scale?: number;
    }
  | {
      readonly id: string;
      readonly kind: 'axis-order';
      readonly pointA: string;
      readonly pointB: string;
      readonly axis: 'x' | 'y';
      /** Desired sign of (B[axis] - A[axis]): +1 or -1. */
      readonly sign: 1 | -1;
      readonly scale?: number;
    }
  | {
      readonly id: string;
      readonly kind: 'loop-area';
      readonly pointIds: readonly string[];
      /** Desired sign of signed polygon area: +1 (CCW) or -1 (CW). */
      readonly sign: 1 | -1;
      readonly scale?: number;
    };

export interface GcsInversionReport2 {
  readonly enabled: boolean;
  readonly barrierCount: number;
  readonly homotopySteps: number;
  readonly preventedFlips: number;
  readonly violatedBarrierIds: readonly string[];
  readonly invertedLoopCount: number;
}

export interface BarrierTerm {
  readonly pointId: string;
  readonly axis: 'x' | 'y';
  readonly deriv: number;
}

export interface BarrierEvaluation {
  readonly signedValue: number;
  readonly rawValue: number;
  readonly terms: readonly BarrierTerm[];
}

export interface HomotopyDimensionEntry {
  readonly constraintId: string;
  readonly initialValue: number;
  readonly targetValue: number;
}

export function signedCross2(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

export function computeLoopSignedArea(
  pointIds: readonly string[],
  getXY: (id: string) => readonly [number, number],
): number {
  const m = pointIds.length;
  if (m < 3) return 0;
  let area2 = 0;
  for (let i = 0; i < m; i++) {
    const [x0, y0] = getXY(pointIds[i]);
    const [x1, y1] = getXY(pointIds[(i + 1) % m]);
    area2 += x0 * y1 - x1 * y0;
  }
  return 0.5 * area2;
}

function canonicalCycleKey(cycle: readonly string[]): string {
  const m = cycle.length;
  if (m === 0) return '';
  let minIdx = 0;
  for (let i = 1; i < m; i++) {
    if (cycle[i] < cycle[minIdx]) minIdx = i;
  }
  const fwd: string[] = [];
  const rev: string[] = [];
  for (let i = 0; i < m; i++) {
    fwd.push(cycle[(minIdx + i) % m]);
    rev.push(cycle[(minIdx - i + m) % m]);
  }
  const kf = fwd.join('|');
  const kr = rev.join('|');
  return kf <= kr ? kf : kr;
}

function findShortestCycleForEdge(
  u: string,
  v: string,
  adj: ReadonlyMap<string, readonly string[]>,
  maxDepth: number,
): string[] | null {
  const parent = new Map<string, string | null>();
  const depth = new Map<string, number>();
  parent.set(u, null);
  depth.set(u, 0);
  const queue: string[] = [u];
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    const d = depth.get(cur) ?? 0;
    if (d >= maxDepth) continue;
    const nbrs = adj.get(cur) ?? [];
    for (const nxt of nbrs) {
      if (cur === u && nxt === v) continue;
      if (nxt === v) {
        const path: string[] = [v];
        let p: string | null = cur;
        while (p !== null) {
          path.push(p);
          p = parent.get(p) ?? null;
        }
        path.reverse();
        return path;
      }
      if (!parent.has(nxt)) {
        parent.set(nxt, cur);
        depth.set(nxt, d + 1);
        queue.push(nxt);
      }
    }
  }
  return null;
}

/**
 * Extracts deterministic simple closed point loops from sketch lines and arc chords.
 */
function addUndirectedEdge(
  adjSet: Map<string, Set<string>>,
  a: string,
  b: string,
  edges?: [string, string][],
): void {
  if (a === b) return;
  let sa = adjSet.get(a);
  if (!sa) {
    sa = new Set<string>();
    adjSet.set(a, sa);
  }
  let sb = adjSet.get(b);
  if (!sb) {
    sb = new Set<string>();
    adjSet.set(b, sb);
  }
  if (!sa.has(b)) {
    sa.add(b);
    sb.add(a);
    if (edges) edges.push(a < b ? [a, b] : [b, a]);
  }
}

export function extractClosedPointLoops(sketch: GcsSketch2): string[][] {
  const adjSet = new Map<string, Set<string>>();
  const edges: [string, string][] = [];
  for (const l of sketch.lines ?? []) addUndirectedEdge(adjSet, l.startPointId, l.endPointId, edges);
  for (const a of sketch.arcs ?? []) addUndirectedEdge(adjSet, a.startPointId, a.endPointId, edges);

  edges.sort((e1, e2) => (e1[0] !== e2[0] ? (e1[0] < e2[0] ? -1 : 1) : e1[1] < e2[1] ? -1 : 1));
  const adj = new Map<string, readonly string[]>();
  for (const [k, s] of adjSet) {
    adj.set(k, [...s].sort());
  }

  const seen = new Set<string>();
  const loops: string[][] = [];
  const maxDepth = Math.min(64, Math.max(8, adj.size));
  for (const [u, v] of edges) {
    const cycle = findShortestCycleForEdge(u, v, adj, maxDepth);
    if (!cycle || cycle.length < 3) continue;
    const key = canonicalCycleKey(cycle);
    if (seen.has(key)) continue;
    seen.add(key);
    loops.push(cycle);
  }
  return loops;
}

function buildEffectiveInitialXY(
  sketch: GcsSketch2,
): {
  readonly getXY: (id: string) => readonly [number, number];
  readonly fixedIds: ReadonlySet<string>;
} {
  const coords = new Map<string, [number, number]>();
  const fixedIds = new Set<string>();
  for (const p of sketch.points) {
    coords.set(p.id, [p.x, p.y]);
    if (p.fixed) fixedIds.add(p.id);
  }
  for (const c of sketch.constraints) {
    if (c.kind === 'fixed') {
      coords.set(c.pointId, [c.x, c.y]);
      fixedIds.add(c.pointId);
    }
  }
  const getXY = (id: string): readonly [number, number] => coords.get(id) ?? [0, 0];
  return { getXY, fixedIds };
}

function canonicalTriangleKey(a: string, b: string, c: string): string {
  const sorted = [a, b, c].sort();
  return `${sorted[0]}|${sorted[1]}|${sorted[2]}`;
}

export function isSoftCornerBarrier(barrier: GcsOrientationBarrier2): boolean {
  return barrier.kind === 'triangle-orientation' && barrier.id.startsWith('auto_corner_');
}

/**
 * Extracts automatic orientation barriers (closed loop signed area, rigid distance-triangle
 * orientation, soft corner triangle orientation, and horizontal/vertical axis-order) from initial
 * geometry, merged with any caller-supplied explicit barriers.
 */
export function extractOrientationBarriers(
  sketch: GcsSketch2,
  explicitBarriers?: readonly GcsOrientationBarrier2[],
): GcsOrientationBarrier2[] {
  const { getXY, fixedIds } = buildEffectiveInitialXY(sketch);
  const barriers: GcsOrientationBarrier2[] = [];
  const lineMap = new Map(sketch.lines?.map(l => [l.id, l]) ?? []);
  const seenTri = new Set<string>();

  // 1. Rigid distance-constrained triangles (3 mutually distance/length-linked points) — hard barriers,
  // registered before soft loop corners so canonical dedup preserves hard rigid-triangle protection.
  const distAdj = new Map<string, Set<string>>();
  for (const c of sketch.constraints) {
    if (c.kind === 'distance') addUndirectedEdge(distAdj, c.pointA, c.pointB);
    else if (c.kind === 'length') {
      const l = lineMap.get(c.lineId);
      if (l) addUndirectedEdge(distAdj, l.startPointId, l.endPointId);
    }
  }
  const distNodes = [...distAdj.keys()].sort();
  let dtIdx = 0;
  for (let i = 0; i < distNodes.length; i++) {
    const a = distNodes[i];
    const na = distAdj.get(a)!;
    for (let j = i + 1; j < distNodes.length; j++) {
      const b = distNodes[j];
      if (!na.has(b)) continue;
      const nb = distAdj.get(b)!;
      for (let k = j + 1; k < distNodes.length; k++) {
        const c = distNodes[k];
        if (!na.has(c) || !nb.has(c)) continue;
        if (fixedIds.has(a) && fixedIds.has(b) && fixedIds.has(c)) continue;
        const [ax, ay] = getXY(a);
        const [bx, by] = getXY(b);
        const [cx, cy] = getXY(c);
        const l1 = Math.hypot(bx - ax, by - ay);
        const l2 = Math.hypot(cx - ax, cy - ay);
        const cross = signedCross2(ax, ay, bx, by, cx, cy);
        if (l1 > 1e-6 && l2 > 1e-6 && Math.abs(cross) > 1e-3 * l1 * l2) {
          const triKey = canonicalTriangleKey(a, b, c);
          if (!seenTri.has(triKey)) {
            seenTri.add(triKey);
            barriers.push({
              id: `auto_dist_tri_${dtIdx++}`,
              kind: 'triangle-orientation',
              pointA: a,
              pointB: b,
              pointC: c,
              sign: cross > 0 ? 1 : -1,
              scale: Math.abs(cross),
            });
          }
        }
      }
    }
  }

  // 2. Closed loop signed-area (hard) & corner triangle-orientation (soft guiding) barriers.
  const loops = extractClosedPointLoops(sketch);
  for (let li = 0; li < loops.length; li++) {
    const loop = loops[li];
    const allFixed = loop.every(id => fixedIds.has(id));
    if (allFixed) continue;
    const area0 = computeLoopSignedArea(loop, getXY);
    if (Math.abs(area0) > 1e-6) {
      barriers.push({
        id: `auto_loop_area_${li}`,
        kind: 'loop-area',
        pointIds: loop,
        sign: area0 > 0 ? 1 : -1,
        scale: Math.abs(area0),
      });
    }
    const m = loop.length;
    for (let i = 0; i < m; i++) {
      const a = loop[(i - 1 + m) % m];
      const b = loop[i];
      const c = loop[(i + 1) % m];
      if (fixedIds.has(a) && fixedIds.has(b) && fixedIds.has(c)) continue;
      const [ax, ay] = getXY(a);
      const [bx, by] = getXY(b);
      const [cx, cy] = getXY(c);
      const l1 = Math.hypot(bx - ax, by - ay);
      const l2 = Math.hypot(cx - bx, cy - by);
      const cross = signedCross2(ax, ay, bx, by, cx, cy);
      if (l1 > 1e-6 && l2 > 1e-6 && Math.abs(cross) > 1e-3 * l1 * l2) {
        const triKey = canonicalTriangleKey(a, b, c);
        if (!seenTri.has(triKey)) {
          seenTri.add(triKey);
          barriers.push({
            id: `auto_corner_${li}_${i}`,
            kind: 'triangle-orientation',
            pointA: a,
            pointB: b,
            pointC: c,
            sign: cross > 0 ? 1 : -1,
            scale: Math.abs(cross),
          });
        }
      }
    }
  }

  // 3. Horizontal / Vertical line axis-order barriers (prevent 180-degree line inversion).
  for (const c of sketch.constraints) {
    if (c.kind === 'horizontal') {
      const l = lineMap.get(c.lineId);
      if (!l) continue;
      if (fixedIds.has(l.startPointId) && fixedIds.has(l.endPointId)) continue;
      const [ax] = getXY(l.startPointId);
      const [bx] = getXY(l.endPointId);
      const dx = bx - ax;
      if (Math.abs(dx) > 1e-6) {
        barriers.push({
          id: `auto_h_order_${c.lineId}`,
          kind: 'axis-order',
          pointA: l.startPointId,
          pointB: l.endPointId,
          axis: 'x',
          sign: dx > 0 ? 1 : -1,
          scale: Math.abs(dx),
        });
      }
    } else if (c.kind === 'vertical') {
      const l = lineMap.get(c.lineId);
      if (!l) continue;
      if (fixedIds.has(l.startPointId) && fixedIds.has(l.endPointId)) continue;
      const [, ay] = getXY(l.startPointId);
      const [, by] = getXY(l.endPointId);
      const dy = by - ay;
      if (Math.abs(dy) > 1e-6) {
        barriers.push({
          id: `auto_v_order_${c.lineId}`,
          kind: 'axis-order',
          pointA: l.startPointId,
          pointB: l.endPointId,
          axis: 'y',
          sign: dy > 0 ? 1 : -1,
          scale: Math.abs(dy),
        });
      }
    }
  }

  // 4. Append explicit caller-supplied barriers.
  if (explicitBarriers) {
    for (const b of explicitBarriers) barriers.push(b);
  }
  return barriers;
}

/**
 * Evaluates a single orientation barrier and its exact analytic partial derivatives
 * with respect to the involved point coordinates.
 */
export function evaluateOrientationBarrier(
  barrier: GcsOrientationBarrier2,
  getXY: (id: string) => readonly [number, number],
): BarrierEvaluation {
  if (barrier.kind === 'triangle-orientation') {
    const [ax, ay] = getXY(barrier.pointA);
    const [bx, by] = getXY(barrier.pointB);
    const [cx, cy] = getXY(barrier.pointC);
    const raw = signedCross2(ax, ay, bx, by, cx, cy);
    const s = barrier.sign;
    return {
      rawValue: raw,
      signedValue: s * raw,
      terms: [
        { pointId: barrier.pointA, axis: 'x', deriv: s * (by - cy) },
        { pointId: barrier.pointA, axis: 'y', deriv: s * (cx - bx) },
        { pointId: barrier.pointB, axis: 'x', deriv: s * (cy - ay) },
        { pointId: barrier.pointB, axis: 'y', deriv: s * (ax - cx) },
        { pointId: barrier.pointC, axis: 'x', deriv: s * (ay - by) },
        { pointId: barrier.pointC, axis: 'y', deriv: s * (bx - ax) },
      ],
    };
  }
  if (barrier.kind === 'half-plane') {
    const [ax, ay] = getXY(barrier.lineStartPointId);
    const [bx, by] = getXY(barrier.lineEndPointId);
    const [px, py] = getXY(barrier.pointId);
    const raw = signedCross2(ax, ay, bx, by, px, py);
    const s = barrier.sign;
    return {
      rawValue: raw,
      signedValue: s * raw,
      terms: [
        { pointId: barrier.lineStartPointId, axis: 'x', deriv: s * (by - py) },
        { pointId: barrier.lineStartPointId, axis: 'y', deriv: s * (px - bx) },
        { pointId: barrier.lineEndPointId, axis: 'x', deriv: s * (py - ay) },
        { pointId: barrier.lineEndPointId, axis: 'y', deriv: s * (ax - px) },
        { pointId: barrier.pointId, axis: 'x', deriv: s * (ay - by) },
        { pointId: barrier.pointId, axis: 'y', deriv: s * (bx - ax) },
      ],
    };
  }
  if (barrier.kind === 'axis-order') {
    const [ax, ay] = getXY(barrier.pointA);
    const [bx, by] = getXY(barrier.pointB);
    const raw = barrier.axis === 'x' ? bx - ax : by - ay;
    const s = barrier.sign;
    return {
      rawValue: raw,
      signedValue: s * raw,
      terms: [
        { pointId: barrier.pointA, axis: barrier.axis, deriv: -s },
        { pointId: barrier.pointB, axis: barrier.axis, deriv: s },
      ],
    };
  }
  // loop-area
  const pts = barrier.pointIds;
  const m = pts.length;
  const raw = computeLoopSignedArea(pts, getXY);
  const s = barrier.sign;
  const terms: BarrierTerm[] = [];
  for (let i = 0; i < m; i++) {
    const prev = pts[(i - 1 + m) % m];
    const next = pts[(i + 1) % m];
    const [px, py] = getXY(prev);
    const [nx, ny] = getXY(next);
    terms.push({ pointId: pts[i], axis: 'x', deriv: 0.5 * s * (ny - py) });
    terms.push({ pointId: pts[i], axis: 'y', deriv: 0.5 * s * (px - nx) });
  }
  return { rawValue: raw, signedValue: s * raw, terms };
}

/**
 * Checks whether a barrier references at least one variable in the given point set.
 */
export function barrierTouchesPoints(
  barrier: GcsOrientationBarrier2,
  pointSet: ReadonlySet<string>,
): boolean {
  if (barrier.kind === 'triangle-orientation') {
    return pointSet.has(barrier.pointA) || pointSet.has(barrier.pointB) || pointSet.has(barrier.pointC);
  }
  if (barrier.kind === 'half-plane') {
    return (
      pointSet.has(barrier.pointId) ||
      pointSet.has(barrier.lineStartPointId) ||
      pointSet.has(barrier.lineEndPointId)
    );
  }
  if (barrier.kind === 'axis-order') {
    return pointSet.has(barrier.pointA) || pointSet.has(barrier.pointB);
  }
  return barrier.pointIds.some(id => pointSet.has(id));
}

/**
 * Plans an adaptive homotopy continuation schedule for large positive dimension edits
 * (e.g., 80 mm -> 5 mm or 5 mm -> 80 mm) so Newton/LM stays inside the non-inverted branch.
 */
export function planDimensionHomotopy(
  sketch: GcsSketch2,
  constraints: readonly GcsConstraint2[],
): { readonly entries: readonly HomotopyDimensionEntry[]; readonly steps: number } {
  const { getXY } = buildEffectiveInitialXY(sketch);
  const ptIds = new Set<string>();
  for (const p of sketch.points) ptIds.add(p.id);
  const lineMap = new Map(sketch.lines?.map(l => [l.id, l]) ?? []);
  const circMap = new Map(sketch.circles?.map(c => [c.id, c]) ?? []);
  const arcMap = new Map(sketch.arcs?.map(a => [a.id, a]) ?? []);

  const entries: HomotopyDimensionEntry[] = [];
  let maxLogRatio = 0;

  for (const c of constraints) {
    let initVal: number | null = null;
    let targetVal: number | null = null;
    if (c.kind === 'distance') {
      if (ptIds.has(c.pointA) && ptIds.has(c.pointB) && c.value > 1e-6) {
        const [ax, ay] = getXY(c.pointA);
        const [bx, by] = getXY(c.pointB);
        initVal = Math.hypot(bx - ax, by - ay);
        targetVal = c.value;
      }
    } else if (c.kind === 'length') {
      const l = lineMap.get(c.lineId);
      if (l && c.value > 1e-6 && ptIds.has(l.startPointId) && ptIds.has(l.endPointId)) {
        const [ax, ay] = getXY(l.startPointId);
        const [bx, by] = getXY(l.endPointId);
        initVal = Math.hypot(bx - ax, by - ay);
        targetVal = c.value;
      }
    } else if (c.kind === 'radius') {
      const ci = circMap.get(c.circleId);
      if (ci && c.value > 1e-6) {
        initVal = ci.radius;
        targetVal = c.value;
      }
    } else if (c.kind === 'arc-radius') {
      const ar = arcMap.get(c.arcId);
      if (ar && c.value > 1e-6) {
        initVal = ar.radius;
        targetVal = c.value;
      }
    }
    if (initVal !== null && targetVal !== null && initVal > 1e-6) {
      const ratio = Math.max(initVal / targetVal, targetVal / initVal);
      if (ratio > 1.35) {
        entries.push({ constraintId: c.id, initialValue: initVal, targetValue: targetVal });
        const lr = Math.abs(Math.log(ratio));
        if (lr > maxLogRatio) maxLogRatio = lr;
      }
    }
  }

  if (entries.length === 0) return { entries, steps: 1 };
  // ~2 continuation steps per e-fold (~2.7x) change, capped at 10 steps for speed.
  const steps = Math.min(10, Math.max(2, Math.ceil(maxLogRatio * 2.2)));
  return { entries, steps };
}

/**
 * Interpolates a homotopy dimension target geometrically at progress `t` in (0, 1].
 */
export function interpolateHomotopyValue(entry: HomotopyDimensionEntry, t: number): number {
  if (t >= 1) return entry.targetValue;
  if (t <= 0) return entry.initialValue;
  return entry.initialValue * Math.pow(entry.targetValue / entry.initialValue, t);
}

/**
 * Evaluates a one-sided smooth quadratic barrier residual when `signedValue < margin`.
 * Returns `null` when strictly inside the safe region or when `weight <= 0` (zero bias on converged solutions).
 * `lengthScaleRatio` dynamically scales area/linear reference margins during shrink edits.
 */
export function evaluateBarrierPenaltyRow(
  barrier: GcsOrientationBarrier2,
  ev: BarrierEvaluation,
  weight: number,
  lengthScaleRatio = 1,
): { readonly residual: number; readonly scaleFactor: number } | null {
  if (!(weight > 0)) return null;
  const clampedRatio = Math.min(1, Math.max(1e-6, Number.isFinite(lengthScaleRatio) ? lengthScaleRatio : 1));
  const scaleMult = barrier.kind === 'axis-order' ? clampedRatio : clampedRatio * clampedRatio;
  const refScale = Math.max(1e-6, (barrier.scale ?? 1) * scaleMult);
  const margin = Math.min(1e-1 * refScale, Math.max(1e-7, 0.015 * refScale));
  if (ev.signedValue >= margin) return null;
  const deficit = margin - ev.signedValue;
  const sqrtW = Math.sqrt(weight);
  const residual = (sqrtW * deficit) / margin;
  const scaleFactor = -sqrtW / margin;
  return { residual, scaleFactor };
}
