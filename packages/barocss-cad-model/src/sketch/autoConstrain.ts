// Rank-Verified Non-Redundant Auto-Constrain Engine for 2D Sketch Outlines (#2173 Part 4).
//
// Infers geometric constraints (Horizontal, Vertical, Parallel, Perpendicular, Equal Length,
// Tangent joints, Concentric, Equal Radius) from drawn sketch geometry and verifies every candidate
// incrementally through `solveGcs2D` so no redundant or conflicting constraint is ever added.
import { solveGcs2D, type GcsSolveStatus2 } from '@barocss/cad-solver/sketch';
import { polygonToGcsSketch } from './gcsBridge';
import { arcOf, type ArcPair } from './profile';
import type { Polygon } from './rules';
import type { SketchRule } from './terms';

export interface AutoConstrainOptions {
  /** Maximum angular deviation (degrees) for H/V, parallel, perpendicular, and tangent detection (default 2°). */
  readonly angleTolDeg?: number;
  /** Maximum relative length/radius difference for equal-length and equal-radius detection (default 0.01 = 1%). */
  readonly lengthTolRel?: number;
  /** Maximum center distance (mm) for concentric arc detection (default 0.25 mm). */
  readonly centerTolMM?: number;
  /** Maximum number of constraints to infer in a single pass (default 64). */
  readonly maxAdded?: number;
}

export type AutoConstraintAdded =
  | { readonly kind: 'horizontal'; readonly edge: number }
  | { readonly kind: 'vertical'; readonly edge: number }
  | { readonly kind: 'parallel'; readonly a: number; readonly b: number }
  | { readonly kind: 'perpendicular'; readonly a: number; readonly b: number }
  | { readonly kind: 'equal'; readonly a: number; readonly b: number }
  | { readonly kind: 'tangent'; readonly point: number }
  | { readonly kind: 'concentric'; readonly pair: ArcPair }
  | { readonly kind: 'equal-radius'; readonly pair: ArcPair };

export interface AutoConstrainResult {
  readonly polygon: Polygon;
  readonly added: readonly AutoConstraintAdded[];
  readonly dofBefore: number;
  readonly dofAfter: number;
  readonly status: GcsSolveStatus2;
}

function samePair(a: readonly [number, number], b: readonly [number, number]): boolean {
  return (a[0] === b[0] && a[1] === b[1]) || (a[0] === b[1] && a[1] === b[0]);
}

function angleSin(ax: number, ay: number, bx: number, by: number): number {
  const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
  if (la < 1e-9 || lb < 1e-9) return 1;
  return Math.abs(ax * by - ay * bx) / (la * lb);
}

function angleCos(ax: number, ay: number, bx: number, by: number): number {
  const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
  if (la < 1e-9 || lb < 1e-9) return 1;
  return Math.abs(ax * bx + ay * by) / (la * lb);
}

/**
 * Infers non-redundant geometric constraints on a closed `Polygon` outline, checking every candidate
 * against the 2D GCS solver's Jacobian rank & residual so DoF decreases monotonically without creating
 * over-constrained or conflicting states.
 */
export function autoConstrainPolygon(
  shape: Polygon,
  options: AutoConstrainOptions = {},
): AutoConstrainResult {
  const rawAngleTolDeg = options.angleTolDeg ?? 2;
  const rawLengthTolRel = options.lengthTolRel ?? 0.01;
  const rawCenterTolMM = options.centerTolMM ?? 0.25;
  const rawMaxAdded = options.maxAdded ?? 64;

  if (shape.points.some(pt => !Number.isFinite(pt[0]) || !Number.isFinite(pt[1]))) {
    return { polygon: shape, added: [], dofBefore: 0, dofAfter: 0, status: 'conflicting' };
  }

  const initialSolve = solveGcs2D(polygonToGcsSketch(shape));
  const dofBefore = initialSolve.dof;
  if (
    !shape.closed
    || shape.points.length < 3
    || !Number.isFinite(rawAngleTolDeg) || rawAngleTolDeg < 0 || rawAngleTolDeg > 90
    || !Number.isFinite(rawLengthTolRel) || rawLengthTolRel < 0
    || !Number.isFinite(rawCenterTolMM) || rawCenterTolMM < 0
    || !Number.isFinite(rawMaxAdded) || rawMaxAdded < 0
  ) {
    return { polygon: shape, added: [], dofBefore, dofAfter: dofBefore, status: initialSolve.status };
  }

  const angleRad = (rawAngleTolDeg * Math.PI) / 180;
  const sinTol = Math.sin(angleRad);
  const lengthTolRel = rawLengthTolRel;
  const centerTolMM = rawCenterTolMM;
  const maxAdded = Math.floor(rawMaxAdded);

  let current: Polygon = {
    ...shape,
    hv: { h: [...(shape.hv?.h ?? [])], v: [...(shape.hv?.v ?? [])] },
    rules: [...(shape.rules ?? [])],
    tangents: [...(shape.tangents ?? [])],
    concentric: [...(shape.concentric ?? [])],
    equalRadii: [...(shape.equalRadii ?? [])],
  };
  let curSolve = initialSolve;
  const added: AutoConstraintAdded[] = [];

  const n = current.points.length;
  const hasBezier = (i: number) => Boolean(current.beziers?.[i]);
  const finiteBulge = (i: number): number | null => {
    const b = current.bulges?.[i] ?? 0;
    return typeof b === 'number' && Number.isFinite(b) ? b : null;
  };
  const isArc = (i: number) => {
    if (hasBezier(i)) return false;
    const b = finiteBulge(i);
    return b !== null && Math.abs(b) > 1e-12;
  };
  const isStraight = (i: number) => !hasBezier(i) && finiteBulge(i) !== null && !isArc(i);
  const segVec = (i: number): [number, number] => {
    const a = current.points[i], b = current.points[(i + 1) % n];
    return [b[0] - a[0], b[1] - a[1]];
  };

  const tryAccept = (nextPoly: Polygon, record: AutoConstraintAdded): boolean => {
    if (added.length >= maxAdded) return false;
    const trial = solveGcs2D(polygonToGcsSketch(nextPoly));
    if (!trial.converged) return false;
    if (trial.redundantConstraintIds.length > curSolve.redundantConstraintIds.length) return false;
    if (trial.conflictingConstraintIds.length > 0) return false;
    if (trial.dof >= curSolve.dof) return false;
    current = nextPoly;
    curSolve = trial;
    added.push(record);
    return true;
  };

  const hasRulePair = (kind: 'parallel' | 'perpendicular' | 'equal', a: number, b: number) =>
    (current.rules ?? []).some(r => r.kind === kind && samePair([r.a, r.b], [a, b]));

  // 1. Horizontal & Vertical straight edges.
  for (let i = 0; i < n; i++) {
    if (!isStraight(i)) continue;
    const [dx, dy] = segVec(i);
    if (Math.hypot(dx, dy) < 1e-6) continue;
    const isH = angleSin(dx, dy, 1, 0) <= sinTol;
    const isV = angleSin(dx, dy, 0, 1) <= sinTol;
    if (isH && !current.hv!.h.includes(i) && !current.hv!.v.includes(i)) {
      const next: Polygon = { ...current, hv: { h: [...current.hv!.h, i].sort((a, b) => a - b), v: [...current.hv!.v] } };
      tryAccept(next, { kind: 'horizontal', edge: i });
    } else if (isV && !current.hv!.v.includes(i) && !current.hv!.h.includes(i)) {
      const next: Polygon = { ...current, hv: { h: [...current.hv!.h], v: [...current.hv!.v, i].sort((a, b) => a - b) } };
      tryAccept(next, { kind: 'vertical', edge: i });
    }
  }

  // 2. Parallel & Perpendicular straight edge pairs (skipping pairs both locked H/V).
  for (let i = 0; i < n; i++) {
    if (!isStraight(i)) continue;
    const [ax, ay] = segVec(i);
    if (Math.hypot(ax, ay) < 1e-6) continue;
    for (let j = i + 1; j < n; j++) {
      if (!isStraight(j)) continue;
      const [bx, by] = segVec(j);
      if (Math.hypot(bx, by) < 1e-6) continue;
      const iHV = current.hv!.h.includes(i) || current.hv!.v.includes(i);
      const jHV = current.hv!.h.includes(j) || current.hv!.v.includes(j);
      if (iHV && jHV) continue;
      if (!hasRulePair('parallel', i, j) && angleSin(ax, ay, bx, by) <= sinTol) {
        const rule: SketchRule = { kind: 'parallel', a: i, b: j };
        tryAccept({ ...current, rules: [...(current.rules ?? []), rule] }, { kind: 'parallel', a: i, b: j });
      } else if (!hasRulePair('perpendicular', i, j) && angleCos(ax, ay, bx, by) <= sinTol) {
        const rule: SketchRule = { kind: 'perpendicular', a: i, b: j };
        tryAccept({ ...current, rules: [...(current.rules ?? []), rule] }, { kind: 'perpendicular', a: i, b: j });
      }
    }
  }

  // 3. Equal-length straight edges.
  for (let i = 0; i < n; i++) {
    if (!isStraight(i)) continue;
    const lenA = Math.hypot(...segVec(i));
    if (lenA < 1e-6) continue;
    for (let j = i + 1; j < n; j++) {
      if (!isStraight(j) || hasRulePair('equal', i, j)) continue;
      const lenB = Math.hypot(...segVec(j));
      if (lenB < 1e-6) continue;
      if (Math.abs(lenA - lenB) / Math.max(lenA, lenB) <= lengthTolRel) {
        const rule: SketchRule = { kind: 'equal', a: i, b: j };
        tryAccept({ ...current, rules: [...(current.rules ?? []), rule] }, { kind: 'equal', a: i, b: j });
      }
    }
  }

  // 4. Tangent line-arc & arc-arc joints.
  const endTangent = (segIdx: number, atEnd: boolean): [number, number] | null => {
    const a = current.points[segIdx], b = current.points[(segIdx + 1) % n];
    const bulge = finiteBulge(segIdx);
    if (bulge === null || hasBezier(segIdx)) return null;
    if (Math.abs(bulge) <= 1e-12) return [b[0] - a[0], b[1] - a[1]];
    const arc = arcOf(a, b, bulge);
    if (!Number.isFinite(arc.start) || !Number.isFinite(arc.sweep) || !Number.isFinite(arc.radius)) return null;
    const theta = atEnd ? arc.start + arc.sweep : arc.start;
    const sgn = arc.sweep >= 0 ? 1 : -1;
    return [-Math.sin(theta) * sgn, Math.cos(theta) * sgn];
  };
  for (let p = 0; p < n; p++) {
    if (current.tangents!.includes(p)) continue;
    const prevSeg = (p - 1 + n) % n;
    if (hasBezier(prevSeg) || hasBezier(p) || finiteBulge(prevSeg) === null || finiteBulge(p) === null) continue;
    if (!isArc(prevSeg) && !isArc(p)) continue;
    const tIn = endTangent(prevSeg, true);
    const tOut = endTangent(p, false);
    if (!tIn || !tOut) continue;
    if (angleSin(tIn[0], tIn[1], tOut[0], tOut[1]) <= sinTol) {
      const next: Polygon = { ...current, tangents: [...current.tangents!, p].sort((a, b) => a - b) };
      tryAccept(next, { kind: 'tangent', point: p });
    }
  }

  // 5. Concentric & Equal-Radius arc pairs.
  const arcGeos = new Map<number, ReturnType<typeof arcOf>>();
  for (let i = 0; i < n; i++) {
    if (!isArc(i)) continue;
    const bulge = finiteBulge(i);
    if (bulge === null) continue;
    const geo = arcOf(current.points[i], current.points[(i + 1) % n], bulge);
    if (!Number.isFinite(geo.center[0]) || !Number.isFinite(geo.center[1]) || !Number.isFinite(geo.radius)) continue;
    arcGeos.set(i, geo);
  }
  const arcIndices = [...arcGeos.keys()];
  for (let ia = 0; ia < arcIndices.length; ia++) {
    for (let ib = ia + 1; ib < arcIndices.length; ib++) {
      const i = arcIndices[ia], j = arcIndices[ib];
      const gA = arcGeos.get(i)!, gB = arcGeos.get(j)!;
      const pair: ArcPair = [i, j];
      if (!current.concentric!.some(p => samePair(p, pair))
        && Math.hypot(gA.center[0] - gB.center[0], gA.center[1] - gB.center[1]) <= centerTolMM) {
        tryAccept({ ...current, concentric: [...current.concentric!, pair] }, { kind: 'concentric', pair });
      }
      if (!current.equalRadii!.some(p => samePair(p, pair))
        && Math.abs(gA.radius - gB.radius) / Math.max(gA.radius, gB.radius, 1e-6) <= lengthTolRel) {
        tryAccept({ ...current, equalRadii: [...current.equalRadii!, pair] }, { kind: 'equal-radius', pair });
      }
    }
  }

  // Clean empty arrays back to canonical optional fields.
  const cleaned: Polygon = { ...current };
  if (!cleaned.hv?.h.length && !cleaned.hv?.v.length) delete cleaned.hv;
  if (!cleaned.rules?.length) delete cleaned.rules;
  if (!cleaned.tangents?.length) delete cleaned.tangents;
  if (!cleaned.concentric?.length) delete cleaned.concentric;
  if (!cleaned.equalRadii?.length) delete cleaned.equalRadii;

  return {
    polygon: cleaned,
    added,
    dofBefore,
    dofAfter: curSolve.dof,
    status: curSolve.status,
  };
}
