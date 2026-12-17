/**
 * #3474 — 3D Parametric Equation Surfaces r(u,v) (Adaptive C² Bicubic NURBS).
 */
import {
  averagedKnots,
  buildBrep,
  checkBrep,
  evalSafeExpressionAst,
  interpolateCurvePlain,
  parseSafeExpression,
  plainBasis,
  plainFindSpan,
  type Brep,
  type BrepCheckReport,
  type Curve,
  type PlainFitSurface,
  type PlainPoint,
  type SafeExprAst,
  type Surface,
} from '@barocss/cad';
import { BarocssError } from '@barocss/cad/plugin';

// ─── Public Types: 3D Parametric Equation Surfaces ───────────────────────────

export type EquationSurfaceCoordSystem = 'explicit' | 'parametric' | 'cylindrical' | 'spherical';
export type EquationSurfaceAngleUnit = 'rad' | 'deg';

export interface EquationSurface3DRequest {
  readonly id?: string;
  readonly coordSystem: EquationSurfaceCoordSystem;
  /** Explicit mode: z(x, y) or z(u, v). */
  readonly zExpr?: string;
  /** Parametric mode: x(u, v), y(u, v), z(u, v). */
  readonly xExpr?: string;
  readonly yExpr?: string;
  /** Cylindrical/Spherical mode: r(u, v). */
  readonly rExpr?: string;
  readonly uRange: readonly [number, number];
  readonly vRange: readonly [number, number];
  readonly angleUnit?: EquationSurfaceAngleUnit;
  readonly parameters?: Readonly<Record<string, number>>;
  readonly initialSamplesU?: number;
  readonly initialSamplesV?: number;
  readonly maxSamples?: number;
  readonly toleranceMM?: number;
  readonly maxRefinements?: number;
}

export interface EquationSurface3DResult {
  readonly brep: Brep;
  readonly surface: Surface;
  readonly coordSystem: EquationSurfaceCoordSystem;
  readonly samplesU: number;
  readonly samplesV: number;
  readonly refinementPasses: number;
  readonly maxDeviationMM: number;
  readonly rmsDeviationMM: number;
  readonly toleranceMM: number;
  readonly toleranceMet: boolean;
  readonly valid: boolean;
  readonly checkReport: BrepCheckReport;
}

// ─── Module-Level Helpers (Zero Nested Functions) ────────────────────────────

export function eqSurfFail(msg: string): never {
  throw new BarocssError('INVALID_INPUT', `[INVALID_INPUT] ${msg}`);
}

function eqSurfParseRequired(expr: string | undefined, label: string): SafeExprAst {
  if (typeof expr !== 'string' || expr.trim().length === 0) {
    eqSurfFail(`Missing required expression '${label}'`);
  }
  const parsed = parseSafeExpression(expr);
  if (!parsed) {
    eqSurfFail(`Invalid mathematical expression for '${label}': ${expr}`);
  }
  return parsed.ast;
}

function eqSurfEvalAst(ast: SafeExprAst, scope: Readonly<Record<string, number>>, label: string): number {
  const res = evalSafeExpressionAst(ast, scope);
  if (!res.ok) {
    eqSurfFail(`Failed evaluating '${label}': ${res.error}`);
  }
  return res.value;
}

interface CompiledEquationSurface {
  readonly coordSystem: EquationSurfaceCoordSystem;
  readonly angleScale: number;
  readonly xAst?: SafeExprAst;
  readonly yAst?: SafeExprAst;
  readonly zAst?: SafeExprAst;
  readonly rAst?: SafeExprAst;
  readonly baseParams: Readonly<Record<string, number>>;
}

function eqSurfEvalPoint(
  compiled: CompiledEquationSurface,
  u: number,
  v: number,
): PlainPoint {
  const scope: Record<string, number> = { ...compiled.baseParams, u, v, x: u, y: v };
  if (compiled.coordSystem === 'explicit') {
    const z = eqSurfEvalAst(compiled.zAst!, scope, 'zExpr');
    return [u, v, z];
  }
  if (compiled.coordSystem === 'parametric') {
    const x = eqSurfEvalAst(compiled.xAst!, scope, 'xExpr');
    const y = eqSurfEvalAst(compiled.yAst!, scope, 'yExpr');
    const z = eqSurfEvalAst(compiled.zAst!, scope, 'zExpr');
    return [x, y, z];
  }
  if (compiled.coordSystem === 'cylindrical') {
    const r = eqSurfEvalAst(compiled.rAst!, scope, 'rExpr');
    const z = eqSurfEvalAst(compiled.zAst!, scope, 'zExpr');
    const theta = u * compiled.angleScale;
    return [r * Math.cos(theta), r * Math.sin(theta), z];
  }
  // spherical: u = azimuth, v = polar angle from +Z
  const r = eqSurfEvalAst(compiled.rAst!, scope, 'rExpr');
  const theta = u * compiled.angleScale;
  const phi = v * compiled.angleScale;
  const sinPhi = Math.sin(phi);
  return [r * sinPhi * Math.cos(theta), r * sinPhi * Math.sin(theta), r * Math.cos(phi)];
}

function eqSurfEvaluatePlainNurbs(surf: PlainFitSurface, u: number, v: number): PlainPoint {
  const nu = surf.points.length - 1;
  const nv = surf.points[0].length - 1;
  const spanU = plainFindSpan(nu, surf.degreeU, u, surf.knotsU);
  const spanV = plainFindSpan(nv, surf.degreeV, v, surf.knotsV);
  const Nu = plainBasis(spanU, u, surf.degreeU, surf.knotsU);
  const Nv = plainBasis(spanV, v, surf.degreeV, surf.knotsV);
  let wx = 0;
  let wy = 0;
  let wz = 0;
  let wSum = 0;
  for (let i = 0; i <= surf.degreeU; i++) {
    const rowIdx = spanU - surf.degreeU + i;
    const bu = Nu[i];
    for (let j = 0; j <= surf.degreeV; j++) {
      const colIdx = spanV - surf.degreeV + j;
      const w = surf.weights[rowIdx][colIdx] * bu * Nv[j];
      const pt = surf.points[rowIdx][colIdx];
      wx += pt[0] * w;
      wy += pt[1] * w;
      wz += pt[2] * w;
      wSum += w;
    }
  }
  const inv = wSum > 1e-15 ? 1 / wSum : 1;
  return [wx * inv, wy * inv, wz * inv];
}

export function eqSurfEvaluateKernelSurface(surf: Surface, u: number, v: number): PlainPoint {
  const nu = surf.controlPoints.length - 1;
  const nv = surf.controlPoints[0].length - 1;
  const spanU = plainFindSpan(nu, surf.degreeU, u, surf.knotsU);
  const spanV = plainFindSpan(nv, surf.degreeV, v, surf.knotsV);
  const Nu = plainBasis(spanU, u, surf.degreeU, surf.knotsU);
  const Nv = plainBasis(spanV, v, surf.degreeV, surf.knotsV);
  let wx = 0;
  let wy = 0;
  let wz = 0;
  let wSum = 0;
  for (let i = 0; i <= surf.degreeU; i++) {
    const rowIdx = spanU - surf.degreeU + i;
    const bu = Nu[i];
    for (let j = 0; j <= surf.degreeV; j++) {
      const colIdx = spanV - surf.degreeV + j;
      const w = surf.weights[rowIdx][colIdx] * bu * Nv[j];
      const pt = surf.controlPoints[rowIdx][colIdx];
      wx += pt[0] * w;
      wy += pt[1] * w;
      wz += pt[2] * w;
      wSum += w;
    }
  }
  const inv = wSum > 1e-15 ? 1 / wSum : 1;
  return [wx * inv, wy * inv, wz * inv];
}

function eqSurfInterpolateUniform(grid: readonly (readonly PlainPoint[])[]): PlainFitSurface {
  const nu = grid.length;
  const nv = grid[0].length;
  const pu = Math.min(3, nu - 1);
  const qv = Math.min(3, nv - 1);
  const ub: number[] = [];
  for (let i = 0; i < nu; i++) ub.push(i / (nu - 1));
  const vb: number[] = [];
  for (let j = 0; j < nv; j++) vb.push(j / (nv - 1));
  const U = averagedKnots(ub, pu);
  const V = averagedKnots(vb, qv);
  const colFits: PlainPoint[][] = [];
  for (let j = 0; j < nv; j++) {
    const col: PlainPoint[] = [];
    for (let i = 0; i < nu; i++) col.push(grid[i][j]);
    colFits.push(interpolateCurvePlain(col, pu, ub, U).points);
  }
  const P: PlainPoint[][] = [];
  const W: number[][] = [];
  for (let i = 0; i < nu; i++) {
    const row: PlainPoint[] = [];
    for (let j = 0; j < nv; j++) row.push(colFits[j][i]);
    const fittedRow = interpolateCurvePlain(row, qv, vb, V).points;
    P.push(fittedRow);
    const wRow: number[] = [];
    for (let j = 0; j < fittedRow.length; j++) wRow.push(1);
    W.push(wRow);
  }
  return { degreeU: pu, degreeV: qv, knotsU: U, knotsV: V, points: P, weights: W };
}

function eqSurfPlainToKernelSurface(surf: PlainFitSurface, id: string): Surface {
  return {
    kind: 'surface',
    id,
    degreeU: surf.degreeU,
    degreeV: surf.degreeV,
    knotsU: surf.knotsU.slice(),
    knotsV: surf.knotsV.slice(),
    controlPoints: surf.points.map(eqSurfClonePointRow),
    weights: surf.weights.map(eqSurfCloneNumberRow),
  };
}

function eqSurfClonePointRow(row: readonly PlainPoint[]): PlainPoint[] {
  const out: PlainPoint[] = [];
  for (let i = 0; i < row.length; i++) {
    out.push([row[i][0], row[i][1], row[i][2]]);
  }
  return out;
}

function eqSurfCloneNumberRow(row: readonly number[]): number[] {
  return row.slice();
}

function eqSurfExtractRowCurve(surf: Surface, rowIdx: number, reverse: boolean, id: string): Curve {
  const pts = surf.controlPoints[rowIdx];
  const wts = surf.weights[rowIdx];
  const cp: PlainPoint[] = [];
  const w: number[] = [];
  if (!reverse) {
    for (let j = 0; j < pts.length; j++) {
      cp.push([pts[j][0], pts[j][1], pts[j][2]]);
      w.push(wts[j]);
    }
    return { kind: 'curve', id, degree: surf.degreeV, knots: surf.knotsV.slice(), controlPoints: cp, weights: w };
  }
  for (let j = pts.length - 1; j >= 0; j--) {
    cp.push([pts[j][0], pts[j][1], pts[j][2]]);
    w.push(wts[j]);
  }
  const kMin = surf.knotsV[0];
  const kMax = surf.knotsV[surf.knotsV.length - 1];
  const revKnots: number[] = [];
  for (let j = surf.knotsV.length - 1; j >= 0; j--) {
    revKnots.push(kMin + kMax - surf.knotsV[j]);
  }
  return { kind: 'curve', id, degree: surf.degreeV, knots: revKnots, controlPoints: cp, weights: w };
}

function eqSurfExtractColCurve(surf: Surface, colIdx: number, reverse: boolean, id: string): Curve {
  const nu = surf.controlPoints.length;
  const cp: PlainPoint[] = [];
  const w: number[] = [];
  if (!reverse) {
    for (let i = 0; i < nu; i++) {
      const p = surf.controlPoints[i][colIdx];
      cp.push([p[0], p[1], p[2]]);
      w.push(surf.weights[i][colIdx]);
    }
    return { kind: 'curve', id, degree: surf.degreeU, knots: surf.knotsU.slice(), controlPoints: cp, weights: w };
  }
  for (let i = nu - 1; i >= 0; i--) {
    const p = surf.controlPoints[i][colIdx];
    cp.push([p[0], p[1], p[2]]);
    w.push(surf.weights[i][colIdx]);
  }
  const kMin = surf.knotsU[0];
  const kMax = surf.knotsU[surf.knotsU.length - 1];
  const revKnots: number[] = [];
  for (let i = surf.knotsU.length - 1; i >= 0; i--) {
    revKnots.push(kMin + kMax - surf.knotsU[i]);
  }
  return { kind: 'curve', id, degree: surf.degreeU, knots: revKnots, controlPoints: cp, weights: w };
}

function eqSurfPointDist(a: readonly number[], b: readonly number[]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function eqSurfCurveSpanFromStart(curve: Curve): number {
  const pts = curve.controlPoints;
  if (pts.length <= 1) return 0;
  const p0 = pts[0];
  let maxD = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = eqSurfPointDist(p0, pts[i]);
    if (d > maxD) maxD = d;
  }
  return maxD;
}

function eqSurfSnapCurveEndpoints(curve: Curve, startPt: PlainPoint, endPt: PlainPoint): Curve {
  const cp = curve.controlPoints.map((p) => [p[0], p[1], p[2]] as PlainPoint);
  cp[0] = [startPt[0], startPt[1], startPt[2]];
  cp[cp.length - 1] = [endPt[0], endPt[1], endPt[2]];
  return {
    ...curve,
    controlPoints: cp,
  };
}

function eqSurfBuildSingleFaceBrep(surf: Surface, bodyId: string): Brep {
  const nu = surf.controlPoints.length;
  const nv = surf.controlPoints[0].length;
  const corners: readonly PlainPoint[] = [
    [surf.controlPoints[0][0][0], surf.controlPoints[0][0][1], surf.controlPoints[0][0][2]],
    [surf.controlPoints[nu - 1][0][0], surf.controlPoints[nu - 1][0][1], surf.controlPoints[nu - 1][0][2]],
    [surf.controlPoints[nu - 1][nv - 1][0], surf.controlPoints[nu - 1][nv - 1][1], surf.controlPoints[nu - 1][nv - 1][2]],
    [surf.controlPoints[0][nv - 1][0], surf.controlPoints[0][nv - 1][1], surf.controlPoints[0][nv - 1][2]],
  ];

  // Estimate surface scale for geometric seam & polar degeneracy tolerance
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      const p = surf.controlPoints[i][j];
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
      if (p[2] < minZ) minZ = p[2];
      if (p[2] > maxZ) maxZ = p[2];
    }
  }
  const bboxDiag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
  const tol = Math.max(1e-5, bboxDiag * 1e-6);

  const cBottom = eqSurfExtractColCurve(surf, 0, false, `${bodyId}_c_bot`);
  const cRight = eqSurfExtractRowCurve(surf, nu - 1, false, `${bodyId}_c_right`);
  const cTop = eqSurfExtractColCurve(surf, nv - 1, true, `${bodyId}_c_top`);
  const cLeft = eqSurfExtractRowCurve(surf, 0, true, `${bodyId}_c_left`);

  const bottomDegenerate = eqSurfCurveSpanFromStart(cBottom) <= tol;
  const topDegenerate = eqSurfCurveSpanFromStart(cTop) <= tol;
  const rightDegenerate = eqSurfCurveSpanFromStart(cRight) <= tol;
  const leftDegenerate = eqSurfCurveSpanFromStart(cLeft) <= tol;

  let uPeriodic = !leftDegenerate && !rightDegenerate;
  for (let j = 0; j < nv && uPeriodic; j++) {
    if (eqSurfPointDist(surf.controlPoints[0][j], surf.controlPoints[nu - 1][j]) > tol) {
      uPeriodic = false;
    }
  }
  let vPeriodic = !bottomDegenerate && !topDegenerate;
  for (let i = 0; i < nu && vPeriodic; i++) {
    if (eqSurfPointDist(surf.controlPoints[i][0], surf.controlPoints[i][nv - 1]) > tol) {
      vPeriodic = false;
    }
  }

  // Merge coincident seam/pole corner vertices via 4-element union-find (#3700)
  const parent = [0, 1, 2, 3];
  const findRoot = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    return r;
  };
  const unite = (a: number, b: number): void => {
    const ra = findRoot(a);
    const rb = findRoot(b);
    if (ra !== rb) {
      if (ra < rb) parent[rb] = ra;
      else parent[ra] = rb;
    }
  };
  if (uPeriodic || bottomDegenerate) unite(0, 1);
  if (uPeriodic || topDegenerate) unite(3, 2);
  if (vPeriodic || leftDegenerate) unite(0, 3);
  if (vPeriodic || rightDegenerate) unite(1, 2);

  const rootToVid = new Map<number, string>();
  const vidToPoint = new Map<string, PlainPoint>();
  const vertices: { id: string; point: PlainPoint }[] = [];
  for (let c = 0; c < 4; c++) {
    const r = findRoot(c);
    if (rootToVid.has(r)) continue;
    let sx = 0, sy = 0, sz = 0, cnt = 0;
    for (let k = 0; k < 4; k++) {
      if (findRoot(k) === r) {
        sx += corners[k][0];
        sy += corners[k][1];
        sz += corners[k][2];
        cnt++;
      }
    }
    const vid = `v${vertices.length}`;
    const pt: PlainPoint = [sx / cnt, sy / cnt, sz / cnt];
    rootToVid.set(r, vid);
    vidToPoint.set(vid, pt);
    vertices.push({ id: vid, point: pt });
  }
  const vOf = (cornerIdx: number): string => rootToVid.get(findRoot(cornerIdx))!;

  const edges: { id: string; vertices: readonly [string, string]; curve: Curve }[] = [];
  const uses: { edge: string; sense: 'forward' | 'reversed' }[] = [];
  const edgeUseCount = new Map<string, number>();
  const addUse = (edgeId: string, sense: 'forward' | 'reversed'): void => {
    uses.push({ edge: edgeId, sense });
    edgeUseCount.set(edgeId, (edgeUseCount.get(edgeId) ?? 0) + 1);
  };

  let botEdgeId: string | null = null;
  if (!bottomDegenerate) {
    const v0 = vOf(0);
    const v1 = vOf(1);
    botEdgeId = 'e_bot';
    edges.push({
      id: botEdgeId,
      vertices: [v0, v1],
      curve: eqSurfSnapCurveEndpoints(cBottom, vidToPoint.get(v0)!, vidToPoint.get(v1)!),
    });
    addUse(botEdgeId, 'forward');
  }

  let rightEdgeId: string | null = null;
  if (!rightDegenerate) {
    const v1 = vOf(1);
    const v2 = vOf(2);
    rightEdgeId = uPeriodic ? 'e_seam_u' : 'e_right';
    edges.push({
      id: rightEdgeId,
      vertices: [v1, v2],
      curve: eqSurfSnapCurveEndpoints(cRight, vidToPoint.get(v1)!, vidToPoint.get(v2)!),
    });
    addUse(rightEdgeId, 'forward');
  }

  if (!topDegenerate) {
    if (vPeriodic && botEdgeId !== null) {
      addUse(botEdgeId, 'reversed');
    } else {
      const v2 = vOf(2);
      const v3 = vOf(3);
      const topId = 'e_top';
      edges.push({
        id: topId,
        vertices: [v2, v3],
        curve: eqSurfSnapCurveEndpoints(cTop, vidToPoint.get(v2)!, vidToPoint.get(v3)!),
      });
      addUse(topId, 'forward');
    }
  }

  if (!leftDegenerate) {
    if (uPeriodic && rightEdgeId !== null) {
      addUse(rightEdgeId, 'reversed');
    } else {
      const v3 = vOf(3);
      const v0 = vOf(0);
      const leftId = 'e_left';
      edges.push({
        id: leftId,
        vertices: [v3, v0],
        curve: eqSurfSnapCurveEndpoints(cLeft, vidToPoint.get(v3)!, vidToPoint.get(v0)!),
      });
      addUse(leftId, 'forward');
    }
  }

  if (uses.length === 0) {
    eqSurfFail('Equation surface collapsed completely to a single degenerate point');
  }

  const allEdgesPaired = edges.length > 0 && edges.every((e) => edgeUseCount.get(e.id) === 2);

  return buildBrep({
    source: { family: 'equation-surface-3d', id: bodyId },
    vertices,
    edges,
    bodies: [
      {
        id: bodyId,
        kind: 'sheet',
        shells: [
          {
            id: 'sheet',
            closed: allEdgesPaired,
            faces: [
              {
                id: 'eq_face',
                surface: surf,
                sense: 'forward',
                loops: [
                  {
                    kind: 'outer',
                    uses,
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  });
}

// ─── Public API 1: 3D Parametric Equation Surfaces ───────────────────────────

/**
 * Generates an adaptive C² bicubic NURBS 3D equation surface r(u,v) in explicit, parametric,
 * cylindrical, or spherical coordinates and wraps it in a strict-valid open-sheet B-Rep.
 */
export function buildEquationSurface3D(req: EquationSurface3DRequest): EquationSurface3DResult {
  if (!req || !req.uRange || !req.vRange) {
    eqSurfFail('EquationSurface3DRequest requires coordSystem, uRange, and vRange');
  }
  const [uMin, uMax] = req.uRange;
  const [vMin, vMax] = req.vRange;
  if (!Number.isFinite(uMin) || !Number.isFinite(uMax) || uMax <= uMin) {
    eqSurfFail('uRange must be finite with uMax > uMin');
  }
  if (!Number.isFinite(vMin) || !Number.isFinite(vMax) || vMax <= vMin) {
    eqSurfFail('vRange must be finite with vMax > vMin');
  }

  if (req.angleUnit !== undefined && req.angleUnit !== 'rad' && req.angleUnit !== 'deg') {
    eqSurfFail(`Unsupported angleUnit '${String(req.angleUnit)}'`);
  }
  const angleScale = req.angleUnit === 'deg' ? Math.PI / 180 : 1;
  const baseParams = req.parameters ?? {};
  for (const [k, val] of Object.entries(baseParams)) {
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      eqSurfFail(`Parameter '${k}' must be a finite number`);
    }
  }

  let compiled: CompiledEquationSurface;
  if (req.coordSystem === 'explicit') {
    compiled = {
      coordSystem: 'explicit',
      angleScale,
      zAst: eqSurfParseRequired(req.zExpr, 'zExpr'),
      baseParams,
    };
  } else if (req.coordSystem === 'parametric') {
    compiled = {
      coordSystem: 'parametric',
      angleScale,
      xAst: eqSurfParseRequired(req.xExpr, 'xExpr'),
      yAst: eqSurfParseRequired(req.yExpr, 'yExpr'),
      zAst: eqSurfParseRequired(req.zExpr, 'zExpr'),
      baseParams,
    };
  } else if (req.coordSystem === 'cylindrical') {
    compiled = {
      coordSystem: 'cylindrical',
      angleScale,
      rAst: eqSurfParseRequired(req.rExpr, 'rExpr'),
      zAst: eqSurfParseRequired(req.zExpr, 'zExpr'),
      baseParams,
    };
  } else if (req.coordSystem === 'spherical') {
    compiled = {
      coordSystem: 'spherical',
      angleScale,
      rAst: eqSurfParseRequired(req.rExpr, 'rExpr'),
      baseParams,
    };
  } else {
    eqSurfFail(`Unsupported coordSystem '${String(req.coordSystem)}'`);
  }

  const tolMM = req.toleranceMM ?? 0.05;
  if (typeof tolMM !== 'number' || !Number.isFinite(tolMM) || tolMM <= 0) {
    eqSurfFail('toleranceMM must be positive');
  }
  if (req.maxSamples !== undefined && (typeof req.maxSamples !== 'number' || !Number.isFinite(req.maxSamples) || req.maxSamples < 5)) {
    eqSurfFail('maxSamples must be a finite number >= 5');
  }
  if (req.maxRefinements !== undefined && (typeof req.maxRefinements !== 'number' || !Number.isFinite(req.maxRefinements) || req.maxRefinements < 0)) {
    eqSurfFail('maxRefinements must be a finite number >= 0');
  }
  if (req.initialSamplesU !== undefined && (typeof req.initialSamplesU !== 'number' || !Number.isFinite(req.initialSamplesU) || req.initialSamplesU < 2)) {
    eqSurfFail('initialSamplesU must be a finite number >= 2');
  }
  if (req.initialSamplesV !== undefined && (typeof req.initialSamplesV !== 'number' || !Number.isFinite(req.initialSamplesV) || req.initialSamplesV < 2)) {
    eqSurfFail('initialSamplesV must be a finite number >= 2');
  }
  const maxSamples = Math.min(65, Math.max(5, Math.floor(req.maxSamples ?? 33)));
  const maxRefinements = Math.min(4, Math.max(0, Math.floor(req.maxRefinements ?? 3)));
  let nu = Math.min(maxSamples, Math.max(4, Math.floor(req.initialSamplesU ?? 9)));
  let nv = Math.min(maxSamples, Math.max(4, Math.floor(req.initialSamplesV ?? 9)));

  let fitted: PlainFitSurface | null = null;
  let maxDev = Infinity;
  let rmsDev = Infinity;
  let passes = 0;

  for (let pass = 0; pass <= maxRefinements; pass++) {
    passes = pass;
    const grid: PlainPoint[][] = [];
    for (let i = 0; i < nu; i++) {
      const tu = i / (nu - 1);
      const u = uMin + (uMax - uMin) * tu;
      const row: PlainPoint[] = [];
      for (let j = 0; j < nv; j++) {
        const tv = j / (nv - 1);
        const v = vMin + (vMax - vMin) * tv;
        row.push(eqSurfEvalPoint(compiled, u, v));
      }
      grid.push(row);
    }

    fitted = eqSurfInterpolateUniform(grid);

    // Measure midpoint deviation between NURBS fit and exact equation surface
    maxDev = 0;
    let sumSq = 0;
    let count = 0;
    for (let i = 0; i < nu - 1; i++) {
      const tuMid = (i + 0.5) / (nu - 1);
      const uMid = uMin + (uMax - uMin) * tuMid;
      for (let j = 0; j < nv - 1; j++) {
        const tvMid = (j + 0.5) / (nv - 1);
        const vMid = vMin + (vMax - vMin) * tvMid;
        const exactPt = eqSurfEvalPoint(compiled, uMid, vMid);
        const fitPt = eqSurfEvaluatePlainNurbs(fitted, tuMid, tvMid);
        const d = Math.hypot(
          exactPt[0] - fitPt[0],
          exactPt[1] - fitPt[1],
          exactPt[2] - fitPt[2],
        );
        if (d > maxDev) maxDev = d;
        sumSq += d * d;
        count++;
      }
    }
    rmsDev = count > 0 ? Math.sqrt(sumSq / count) : 0;

    if (maxDev <= tolMM || (nu >= maxSamples && nv >= maxSamples)) {
      break;
    }
    nu = Math.min(maxSamples, nu * 2 - 1);
    nv = Math.min(maxSamples, nv * 2 - 1);
  }

  const bodyId = req.id ?? 'equation_surface_3d';
  const surface = eqSurfPlainToKernelSurface(fitted!, `${bodyId}_surface`);
  const brep = eqSurfBuildSingleFaceBrep(surface, bodyId);
  const checkReport = checkBrep(brep, { strict: true });
  const toleranceMet = maxDev <= tolMM;

  return {
    brep,
    surface,
    coordSystem: req.coordSystem,
    samplesU: nu,
    samplesV: nv,
    refinementPasses: passes,
    maxDeviationMM: maxDev,
    rmsDeviationMM: rmsDev,
    toleranceMM: tolMM,
    toleranceMet,
    valid: checkReport.valid && toleranceMet,
    checkReport,
  };
}
