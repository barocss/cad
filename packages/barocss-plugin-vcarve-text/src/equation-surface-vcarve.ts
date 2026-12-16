/**
 * #3474 — 3D Parametric Equation Surfaces r(u,v) (Adaptive C² Bicubic NURBS)
 * & True 3D Medial-Axis V-Carve Engraving on Planar and Curved Faces.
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
  type BrepFaceInput,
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
  readonly valid: boolean;
  readonly checkReport: BrepCheckReport;
}

// ─── Public Types: True 3D Medial-Axis V-Carve Engraving ─────────────────────

export type VCarveSurfaceTarget =
  | { readonly kind: 'planar'; readonly zOffsetMM?: number }
  | {
      readonly kind: 'nurbs';
      readonly surface: Surface;
      readonly uBounds?: readonly [number, number];
      readonly vBounds?: readonly [number, number];
      /** Optional normal flip flag (`true` reverses the coherent `du × dv` engraving normal). */
      readonly flipNormal?: boolean;
    };

export interface MedialAxisVCarveRequest {
  readonly id?: string;
  /** Closed 2D glyph/artwork contours in mm (first is outer CCW, optional subsequent rings). */
  readonly contours: readonly (readonly (readonly [number, number])[])[];
  /** Included V-bit cutter angle in degrees (e.g. 60, 90, 120). */
  readonly vBitAngleDeg: number;
  /** Optional flat-bottom depth cap in mm (limits carve depth on wide strokes). */
  readonly maxDepthMM?: number;
  /** Optional curved or planar target surface to engrave onto. */
  readonly targetSurface?: VCarveSurfaceTarget;
  /** Interior medial-axis sampling spacing in mm (defaults to adaptive stroke resolution). */
  readonly medialStepMM?: number;
  /** Maximum sharp-corner interior angle in degrees to classify as a chiseled corner tip (default 155). */
  readonly sharpCornerAngleDeg?: number;
}

export interface VCarveMedialNode {
  readonly point2D: readonly [number, number];
  readonly inscribedRadiusMM: number;
  readonly carveDepthMM: number;
  readonly point3D: readonly [number, number, number];
  readonly isSharpCornerTip: boolean;
}

export interface VCarveTroughMesh {
  readonly positions: Float64Array;
  readonly indices: Uint32Array;
  readonly triangleCount: number;
}

export interface MedialAxisVCarveResult {
  readonly brep: Brep;
  readonly medialSpine: readonly VCarveMedialNode[];
  readonly sharpCornerCount: number;
  readonly maxCarveDepthMM: number;
  readonly removedVolumeEstimateMM3: number;
  readonly troughMesh: VCarveTroughMesh;
  readonly valid: boolean;
  readonly checkReport: BrepCheckReport;
}

// ─── Module-Level Helpers (Zero Nested Functions) ────────────────────────────

function eqSurfFail(msg: string): never {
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

function eqSurfEvaluateKernelSurface(surf: Surface, u: number, v: number): PlainPoint {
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

  return {
    brep,
    surface,
    coordSystem: req.coordSystem,
    samplesU: nu,
    samplesV: nv,
    refinementPasses: passes,
    maxDeviationMM: maxDev,
    rmsDeviationMM: rmsDev,
    valid: checkReport.valid,
    checkReport,
  };
}

// ─── Medial-Axis V-Carve Helpers ─────────────────────────────────────────────

interface VCarveEdge2D {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly contourIdx: number;
  readonly edgeIdx: number;
}

function vcarveSignedArea(ring: readonly (readonly [number, number])[]): number {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const j = (i + 1) % ring.length;
    a += ring[i][0] * ring[j][1] - ring[j][0] * ring[i][1];
  }
  return 0.5 * a;
}

function vcarvePointInRing(px: number, py: number, ring: readonly (readonly [number, number])[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersects = (yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-30) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function vcarvePointInContours(
  px: number,
  py: number,
  contours: readonly (readonly (readonly [number, number])[])[],
): boolean {
  let insideCount = 0;
  for (let c = 0; c < contours.length; c++) {
    if (vcarvePointInRing(px, py, contours[c])) insideCount++;
  }
  return (insideCount & 1) === 1;
}

function vcarvePointToSegDist(px: number, py: number, e: VCarveEdge2D): number {
  const dx = e.x1 - e.x0;
  const dy = e.y1 - e.y0;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-18) return Math.hypot(px - e.x0, py - e.y0);
  let t = ((px - e.x0) * dx + (py - e.y0) * dy) / len2;
  if (t < 0) t = 0;
  if (t > 1) t = 1;
  return Math.hypot(px - (e.x0 + t * dx), py - (e.y0 + t * dy));
}

function vcarveMinDistToEdges(px: number, py: number, edges: readonly VCarveEdge2D[]): number {
  let best = Infinity;
  for (let i = 0; i < edges.length; i++) {
    const d = vcarvePointToSegDist(px, py, edges[i]);
    if (d < best) best = d;
  }
  return best;
}

function vcarveValidateUvBounds(
  bounds: readonly [number, number],
  label: string,
): readonly [number, number] {
  if (
    !Array.isArray(bounds)
    || bounds.length !== 2
    || typeof bounds[0] !== 'number'
    || typeof bounds[1] !== 'number'
    || !Number.isFinite(bounds[0])
    || !Number.isFinite(bounds[1])
    || bounds[1] <= bounds[0]
  ) {
    eqSurfFail(`${label} must be finite [min, max] with max > min`);
  }
  return bounds;
}

function vcarveValidateTargetSurface(target: VCarveSurfaceTarget): void {
  if (!target || typeof target !== 'object') {
    eqSurfFail('targetSurface must be a valid planar or nurbs target');
  }
  if (target.kind === 'planar') {
    if (
      target.zOffsetMM !== undefined
      && (typeof target.zOffsetMM !== 'number' || !Number.isFinite(target.zOffsetMM))
    ) {
      eqSurfFail('targetSurface.zOffsetMM must be a finite number');
    }
    return;
  }
  if (target.kind === 'nurbs') {
    const surf = target.surface;
    if (
      !surf
      || !Array.isArray(surf.knotsU)
      || surf.knotsU.length < 2
      || !Array.isArray(surf.knotsV)
      || surf.knotsV.length < 2
      || !Array.isArray(surf.controlPoints)
      || surf.controlPoints.length < 2
      || !Array.isArray(surf.controlPoints[0])
      || surf.controlPoints[0].length < 2
    ) {
      eqSurfFail('targetSurface.surface must be a valid NURBS surface');
    }
    const uBounds: readonly [number, number] = target.uBounds
      ?? [surf.knotsU[0], surf.knotsU[surf.knotsU.length - 1]];
    const vBounds: readonly [number, number] = target.vBounds
      ?? [surf.knotsV[0], surf.knotsV[surf.knotsV.length - 1]];
    vcarveValidateUvBounds(uBounds, 'targetSurface.uBounds');
    vcarveValidateUvBounds(vBounds, 'targetSurface.vBounds');
    return;
  }
  eqSurfFail(`Unsupported targetSurface.kind '${String((target as { kind?: unknown }).kind)}'`);
}

function vcarveSampleSurfaceNormal(
  surface: Surface,
  u: number,
  v: number,
  uBounds: readonly [number, number],
  vBounds: readonly [number, number],
): PlainPoint | null {
  vcarveValidateUvBounds(uBounds, 'uBounds');
  vcarveValidateUvBounds(vBounds, 'vBounds');
  if (!Number.isFinite(u) || !Number.isFinite(v)) {
    eqSurfFail('Surface normal sample coordinates (u, v) must be finite');
  }
  const du = (uBounds[1] - uBounds[0]) * 1e-4;
  const dv = (vBounds[1] - vBounds[0]) * 1e-4;
  const u1 = Math.min(uBounds[1], u + du);
  const u0 = Math.max(uBounds[0], u - du);
  const v1 = Math.min(vBounds[1], v + dv);
  const v0 = Math.max(vBounds[0], v - dv);
  const pu1 = eqSurfEvaluateKernelSurface(surface, u1, v);
  const pu0 = eqSurfEvaluateKernelSurface(surface, u0, v);
  const pv1 = eqSurfEvaluateKernelSurface(surface, u, v1);
  const pv0 = eqSurfEvaluateKernelSurface(surface, u, v0);
  const tx = pu1[0] - pu0[0];
  const ty = pu1[1] - pu0[1];
  const tz = pu1[2] - pu0[2];
  const bx = pv1[0] - pv0[0];
  const by = pv1[1] - pv0[1];
  const bz = pv1[2] - pv0[2];
  const nx = ty * bz - tz * by;
  const ny = tz * bx - tx * bz;
  const nz = tx * by - ty * bx;
  const nLen = Math.hypot(nx, ny, nz);
  if (nLen < 1e-12) return null;
  return [nx / nLen, ny / nLen, nz / nLen];
}

function vcarveMapTo3D(
  x: number,
  y: number,
  depthMM: number,
  target: VCarveSurfaceTarget,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
): PlainPoint {
  if (target.kind === 'planar') {
    const z0 = target.zOffsetMM ?? 0;
    return [x, y, z0 - depthMM];
  }
  const uBounds = vcarveValidateUvBounds(
    target.uBounds ?? [target.surface.knotsU[0], target.surface.knotsU[target.surface.knotsU.length - 1]],
    'targetSurface.uBounds',
  );
  const vBounds = vcarveValidateUvBounds(
    target.vBounds ?? [target.surface.knotsV[0], target.surface.knotsV[target.surface.knotsV.length - 1]],
    'targetSurface.vBounds',
  );
  const sx = Math.max(1e-9, maxX - minX);
  const sy = Math.max(1e-9, maxY - minY);
  const tu = Math.min(1, Math.max(0, (x - minX) / sx));
  const tv = Math.min(1, Math.max(0, (y - minY) / sy));
  const u = uBounds[0] + (uBounds[1] - uBounds[0]) * tu;
  const v = vBounds[0] + (vBounds[1] - vBounds[0]) * tv;
  const p = eqSurfEvaluateKernelSurface(target.surface, u, v);

  // Use the coherent parametric surface normal `du × dv` without any discontinuous `nz >= 0` sign flip (#3700).
  let unitN = vcarveSampleSurfaceNormal(target.surface, u, v, uBounds, vBounds);
  if (!unitN) {
    // At a degenerate pole/boundary, nudge slightly inward toward domain center for coherent limiting normal.
    const uMid = 0.5 * (uBounds[0] + uBounds[1]);
    const vMid = 0.5 * (vBounds[0] + vBounds[1]);
    unitN = vcarveSampleSurfaceNormal(
      target.surface,
      u + (uMid - u) * 1e-3,
      v + (vMid - v) * 1e-3,
      uBounds,
      vBounds,
    );
  }
  if (!unitN) return [p[0], p[1], p[2] - depthMM];
  const normalSign = target.flipNormal ? -1 : 1;
  return [
    p[0] - depthMM * unitN[0] * normalSign,
    p[1] - depthMM * unitN[1] * normalSign,
    p[2] - depthMM * unitN[2] * normalSign,
  ];
}

function vcarveMakePlanarTriangleSurface(p0: PlainPoint, p1: PlainPoint, p2: PlainPoint, id: string): Surface {
  const p11: PlainPoint = [
    p1[0] + p2[0] - p0[0],
    p1[1] + p2[1] - p0[1],
    p1[2] + p2[2] - p0[2],
  ];
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [p0, p2],
      [p1, p11],
    ],
    weights: [
      [1, 1],
      [1, 1],
    ],
  };
}

function vcarveMakeLineCurve(a: PlainPoint, b: PlainPoint, id: string): Curve {
  return {
    kind: 'curve',
    id,
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [
      [a[0], a[1], a[2]],
      [b[0], b[1], b[2]],
    ],
    weights: [1, 1],
  };
}

function vcarveBuildFacetedBrep(
  positions: Float64Array,
  indices: Uint32Array,
  bodyId: string,
): Brep {
  const numVerts = positions.length / 3;
  const vertices: { id: string; point: PlainPoint }[] = [];
  for (let i = 0; i < numVerts; i++) {
    vertices.push({
      id: `v${i}`,
      point: [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]],
    });
  }

  const edgeMap = new Map<string, string>();
  const edges: { id: string; vertices: readonly [string, string]; curve: Curve }[] = [];
  const faces: BrepFaceInput[] = [];

  for (let t = 0; t < indices.length; t += 3) {
    const i0 = indices[t];
    const i1 = indices[t + 1];
    const i2 = indices[t + 2];
    const p0: PlainPoint = [positions[i0 * 3], positions[i0 * 3 + 1], positions[i0 * 3 + 2]];
    const p1: PlainPoint = [positions[i1 * 3], positions[i1 * 3 + 1], positions[i1 * 3 + 2]];
    const p2: PlainPoint = [positions[i2 * 3], positions[i2 * 3 + 1], positions[i2 * 3 + 2]];

    // Skip degenerate zero-area triangles
    const e1x = p1[0] - p0[0];
    const e1y = p1[1] - p0[1];
    const e1z = p1[2] - p0[2];
    const e2x = p2[0] - p0[0];
    const e2y = p2[1] - p0[1];
    const e2z = p2[2] - p0[2];
    const area2 = Math.hypot(
      e1y * e2z - e1z * e2y,
      e1z * e2x - e1x * e2z,
      e1x * e2y - e1y * e2x,
    );
    if (area2 < 1e-10) continue;

    const pairIndices: readonly [number, number][] = [
      [i0, i1],
      [i1, i2],
      [i2, i0],
    ];
    const uses: { edge: string; sense: 'forward' | 'reversed' }[] = [];
    for (let k = 0; k < 3; k++) {
      const a = pairIndices[k][0];
      const b = pairIndices[k][1];
      const lo = a < b ? a : b;
      const hi = a < b ? b : a;
      const key = `${lo}_${hi}`;
      let eid = edgeMap.get(key);
      if (!eid) {
        eid = `e${edges.length}`;
        edgeMap.set(key, eid);
        const pa: PlainPoint = [positions[lo * 3], positions[lo * 3 + 1], positions[lo * 3 + 2]];
        const pb: PlainPoint = [positions[hi * 3], positions[hi * 3 + 1], positions[hi * 3 + 2]];
        edges.push({ id: eid, vertices: [`v${lo}`, `v${hi}`], curve: vcarveMakeLineCurve(pa, pb, `${bodyId}_${eid}`) });
      }
      uses.push({ edge: eid, sense: a === lo ? 'forward' : 'reversed' });
    }

    faces.push({
      id: `f${faces.length}`,
      surface: vcarveMakePlanarTriangleSurface(p0, p1, p2, `${bodyId}_s${faces.length}`),
      sense: 'forward',
      loops: [{ kind: 'outer', uses }],
    });
  }

  // Partition faces into edge-connected shell components so multi-letter / multi-island
  // V-carve troughs produce strict-valid connected shells (#4352).
  const edgeToFaceIdxs = new Map<string, number[]>();
  for (let fi = 0; fi < faces.length; fi++) {
    for (const lp of faces[fi].loops) {
      for (const u of lp.uses) {
        let list = edgeToFaceIdxs.get(u.edge);
        if (!list) { list = []; edgeToFaceIdxs.set(u.edge, list); }
        list.push(fi);
      }
    }
  }
  const visited = new Uint8Array(faces.length);
  const shells: { id: string; closed: boolean; faces: typeof faces }[] = [];
  for (let start = 0; start < faces.length; start++) {
    if (visited[start]) continue;
    visited[start] = 1;
    const queue = [start];
    const compFaces: typeof faces = [];
    for (let q = 0; q < queue.length; q++) {
      const fi = queue[q];
      compFaces.push(faces[fi]);
      for (const lp of faces[fi].loops) {
        for (const u of lp.uses) {
          for (const nb of edgeToFaceIdxs.get(u.edge) ?? []) {
            if (!visited[nb]) { visited[nb] = 1; queue.push(nb); }
          }
        }
      }
    }
    shells.push({
      id: shells.length === 0 ? 'vcarve_trough' : `vcarve_trough_${shells.length}`,
      closed: false,
      faces: compFaces,
    });
  }

  return buildBrep({
    source: { family: 'medial-axis-vcarve', id: bodyId },
    vertices,
    edges,
    bodies: [
      {
        id: bodyId,
        kind: 'sheet',
        shells,
      },
    ],
  });
}

interface VCarveVert2D {
  readonly x: number;
  readonly y: number;
  readonly nx: number;
  readonly ny: number;
  readonly isBoundary: boolean;
}

function vcarveOrient2(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function vcarveInCircleCCW(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  px: number,
  py: number,
): boolean {
  const dxA = ax - px;
  const dyA = ay - py;
  const dxB = bx - px;
  const dyB = by - py;
  const dxC = cx - px;
  const dyC = cy - py;
  const dA = dxA * dxA + dyA * dyA;
  const dB = dxB * dxB + dyB * dyB;
  const dC = dxC * dxC + dyC * dyC;
  const det =
    dxA * (dyB * dC - dyC * dB) -
    dyA * (dxB * dC - dxC * dB) +
    dA * (dxB * dyC - dxC * dyB);
  return det > 1e-12;
}

function vcarveCircumcenter2D(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): readonly [number, number] | null {
  const bx1 = bx - ax;
  const by1 = by - ay;
  const cx1 = cx - ax;
  const cy1 = cy - ay;
  const d = 2 * (bx1 * cy1 - by1 * cx1);
  if (Math.abs(d) < 1e-12) return null;
  const b2 = bx1 * bx1 + by1 * by1;
  const c2 = cx1 * cx1 + cy1 * cy1;
  const ux = (cy1 * b2 - by1 * c2) / d;
  const uy = (bx1 * c2 - cx1 * b2) / d;
  return [ax + ux, ay + uy];
}

function vcarveEdgeKey(a: number, b: number): string {
  return a < b ? `${a}_${b}` : `${b}_${a}`;
}

function vcarveSegsStrictlyIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const o1 = vcarveOrient2(ax, ay, bx, by, cx, cy);
  const o2 = vcarveOrient2(ax, ay, bx, by, dx, dy);
  if ((o1 >= -1e-12 && o2 >= -1e-12) || (o1 <= 1e-12 && o2 <= 1e-12)) return false;
  const o3 = vcarveOrient2(cx, cy, dx, dy, ax, ay);
  const o4 = vcarveOrient2(cx, cy, dx, dy, bx, by);
  if ((o3 >= -1e-12 && o4 >= -1e-12) || (o3 <= 1e-12 && o4 <= 1e-12)) return false;
  return true;
}

function vcarvePointInTriNorm(
  px: number,
  py: number,
  a: VCarveVert2D,
  b: VCarveVert2D,
  c: VCarveVert2D,
  eps = 1e-11,
): boolean {
  return (
    vcarveOrient2(a.nx, a.ny, b.nx, b.ny, px, py) >= -eps &&
    vcarveOrient2(b.nx, b.ny, c.nx, c.ny, px, py) >= -eps &&
    vcarveOrient2(c.nx, c.ny, a.nx, a.ny, px, py) >= -eps
  );
}

function vcarveEarClipChain(
  chain: readonly number[],
  verts: readonly VCarveVert2D[],
): [number, number, number][] {
  const poly = chain.slice();
  const out: [number, number, number][] = [];
  let guard = poly.length * poly.length + 16;
  while (poly.length > 3 && guard-- > 0) {
    let clipped = false;
    const m = poly.length;
    for (let i = 0; i < m; i++) {
      const iPrev = poly[(i - 1 + m) % m];
      const iCurr = poly[i];
      const iNext = poly[(i + 1) % m];
      const a = verts[iPrev];
      const b = verts[iCurr];
      const c = verts[iNext];
      if (vcarveOrient2(a.nx, a.ny, b.nx, b.ny, c.nx, c.ny) <= 1e-12) continue;
      let containsOther = false;
      for (let k = 0; k < m; k++) {
        const vk = poly[k];
        if (vk === iPrev || vk === iCurr || vk === iNext) continue;
        if (vcarvePointInTriNorm(verts[vk].nx, verts[vk].ny, a, b, c, 1e-12)) {
          containsOther = true;
          break;
        }
      }
      if (!containsOther) {
        out.push([iPrev, iCurr, iNext]);
        poly.splice(i, 1);
        clipped = true;
        break;
      }
    }
    if (!clipped) break;
  }
  if (poly.length === 3) {
    const a = verts[poly[0]];
    const b = verts[poly[1]];
    const c = verts[poly[2]];
    const o = vcarveOrient2(a.nx, a.ny, b.nx, b.ny, c.nx, c.ny);
    if (o > 1e-12) out.push([poly[0], poly[1], poly[2]]);
    else if (o < -1e-12) out.push([poly[0], poly[2], poly[1]]);
  }
  return out;
}

function vcarveRecoverConstraintEdge(
  tris: [number, number, number][],
  verts: readonly VCarveVert2D[],
  u: number,
  v: number,
): void {
  const targetKey = vcarveEdgeKey(u, v);
  for (let i = 0; i < tris.length; i++) {
    const [a, b, c] = tris[i];
    if (
      vcarveEdgeKey(a, b) === targetKey ||
      vcarveEdgeKey(b, c) === targetKey ||
      vcarveEdgeKey(c, a) === targetKey
    ) {
      return;
    }
  }

  const vu = verts[u];
  const vv = verts[v];
  const crossingIdx: number[] = [];
  for (let i = 0; i < tris.length; i++) {
    const [a, b, c] = tris[i];
    const pairs: readonly [number, number][] = [
      [a, b],
      [b, c],
      [c, a],
    ];
    let crosses = false;
    for (let k = 0; k < 3; k++) {
      const p = pairs[k][0];
      const q = pairs[k][1];
      if (p === u || p === v || q === u || q === v) continue;
      if (vcarveSegsStrictlyIntersect(vu.nx, vu.ny, vv.nx, vv.ny, verts[p].nx, verts[p].ny, verts[q].nx, verts[q].ny)) {
        crosses = true;
        break;
      }
    }
    if (crosses) crossingIdx.push(i);
  }
  if (crossingIdx.length === 0) return;

  const removeSet = new Set(crossingIdx);
  const directedCounts = new Map<string, { readonly a: number; readonly b: number; count: number }>();
  for (let i = 0; i < crossingIdx.length; i++) {
    const [a, b, c] = tris[crossingIdx[i]];
    const pairs: readonly [number, number][] = [
      [a, b],
      [b, c],
      [c, a],
    ];
    for (let k = 0; k < 3; k++) {
      const ea = pairs[k][0];
      const eb = pairs[k][1];
      const key = vcarveEdgeKey(ea, eb);
      const prev = directedCounts.get(key);
      if (prev) prev.count += 1;
      else directedCounts.set(key, { a: ea, b: eb, count: 1 });
    }
  }

  // Build next-vertex map along the CCW cavity boundary
  const nextByVert = new Map<number, number[]>();
  for (const e of directedCounts.values()) {
    if (e.count !== 1) continue;
    let list = nextByVert.get(e.a);
    if (!list) {
      list = [];
      nextByVert.set(e.a, list);
    }
    list.push(e.b);
  }

  const tracePath = (start: number, stop: number): number[] | null => {
    const path = [start];
    const visited = new Set<number>([start]);
    let cur = start;
    let guard = directedCounts.size + 4;
    while (cur !== stop && guard-- > 0) {
      const nexts = nextByVert.get(cur);
      if (!nexts || nexts.length === 0) return null;
      let picked = -1;
      for (let i = 0; i < nexts.length; i++) {
        const cand = nexts[i];
        if (cand === stop || !visited.has(cand)) {
          picked = cand;
          break;
        }
      }
      if (picked < 0) return null;
      path.push(picked);
      visited.add(picked);
      cur = picked;
    }
    return cur === stop ? path : null;
  };

  const upper = tracePath(u, v);
  const lower = tracePath(v, u);
  if (!upper || !lower) return;

  const kept: [number, number, number][] = [];
  for (let i = 0; i < tris.length; i++) {
    if (!removeSet.has(i)) kept.push(tris[i]);
  }
  tris.length = 0;
  for (let i = 0; i < kept.length; i++) tris.push(kept[i]);

  const upperTris = vcarveEarClipChain(upper, verts);
  const lowerTris = vcarveEarClipChain(lower, verts);
  for (let i = 0; i < upperTris.length; i++) tris.push(upperTris[i]);
  for (let i = 0; i < lowerTris.length; i++) tris.push(lowerTris[i]);
}

function vcarveLawsonFlipPass(
  tris: [number, number, number][],
  verts: readonly VCarveVert2D[],
  constrainedEdges: ReadonlySet<string>,
): void {
  const maxPasses = 12;
  for (let pass = 0; pass < maxPasses; pass++) {
    const edgeToTris = new Map<string, { readonly tIdx: number; readonly opp: number; readonly a: number; readonly b: number }[]>();
    for (let ti = 0; ti < tris.length; ti++) {
      const [i0, i1, i2] = tris[ti];
      const edges: readonly [number, number, number][] = [
        [i0, i1, i2],
        [i1, i2, i0],
        [i2, i0, i1],
      ];
      for (let k = 0; k < 3; k++) {
        const [a, b, opp] = edges[k];
        const key = vcarveEdgeKey(a, b);
        if (constrainedEdges.has(key)) continue;
        let list = edgeToTris.get(key);
        if (!list) {
          list = [];
          edgeToTris.set(key, list);
        }
        list.push({ tIdx: ti, opp, a, b });
      }
    }

    let flippedAny = false;
    const touched = new Set<number>();
    for (const pair of edgeToTris.values()) {
      if (pair.length !== 2) continue;
      const e1 = pair[0];
      const e2 = pair[1];
      if (touched.has(e1.tIdx) || touched.has(e2.tIdx)) continue;
      // e1 has CCW triangle (a, b, c) and e2 has CCW triangle (b, a, d)
      const a = e1.a;
      const b = e1.b;
      const c = e1.opp;
      const d = e2.opp;
      if (c === d) continue;
      const va = verts[a];
      const vb = verts[b];
      const vc = verts[c];
      const vd = verts[d];
      // Verify strict quad convexity before flipping (a, b) -> (c, d)
      const o1 = vcarveOrient2(vc.nx, vc.ny, vd.nx, vd.ny, vb.nx, vb.ny);
      const o2 = vcarveOrient2(vd.nx, vd.ny, vc.nx, vc.ny, va.nx, va.ny);
      if (o1 <= 1e-12 || o2 <= 1e-12) continue;
      if (vcarveInCircleCCW(va.nx, va.ny, vb.nx, vb.ny, vc.nx, vc.ny, vd.nx, vd.ny)) {
        tris[e1.tIdx] = [c, d, b];
        tris[e2.tIdx] = [d, c, a];
        touched.add(e1.tIdx);
        touched.add(e2.tIdx);
        flippedAny = true;
      }
    }
    if (!flippedAny) break;
  }
}

function vcarveBuildConstrainedDelaunay2D(
  verts: VCarveVert2D[],
  constraints: readonly (readonly [number, number])[],
  contours: readonly (readonly (readonly [number, number])[])[],
): [number, number, number][] {
  const nB = verts.length;
  // Append 3 super-triangle vertices in normalized [0, 1]^2 coordinates
  const super0 = nB;
  const super1 = nB + 1;
  const super2 = nB + 2;
  verts.push(
    { x: 0, y: 0, nx: -5, ny: -5, isBoundary: false },
    { x: 0, y: 0, nx: 15, ny: -5, isBoundary: false },
    { x: 0, y: 0, nx: 5, ny: 15, isBoundary: false },
  );

  const tris: [number, number, number][] = [[super0, super1, super2]];

  for (let pi = 0; pi < nB; pi++) {
    const p = verts[pi];
    const bad: number[] = [];
    for (let ti = 0; ti < tris.length; ti++) {
      const [i0, i1, i2] = tris[ti];
      if (vcarveInCircleCCW(verts[i0].nx, verts[i0].ny, verts[i1].nx, verts[i1].ny, verts[i2].nx, verts[i2].ny, p.nx, p.ny)) {
        bad.push(ti);
      }
    }
    if (bad.length === 0) {
      for (let ti = 0; ti < tris.length; ti++) {
        const [i0, i1, i2] = tris[ti];
        if (vcarvePointInTriNorm(p.nx, p.ny, verts[i0], verts[i1], verts[i2])) {
          bad.push(ti);
          break;
        }
      }
    }
    if (bad.length === 0) continue;

    const badSet = new Set(bad);
    const edgeCounts = new Map<string, { readonly a: number; readonly b: number; count: number }>();
    for (let bi = 0; bi < bad.length; bi++) {
      const [i0, i1, i2] = tris[bad[bi]];
      const pairs: readonly [number, number][] = [
        [i0, i1],
        [i1, i2],
        [i2, i0],
      ];
      for (let k = 0; k < 3; k++) {
        const ea = pairs[k][0];
        const eb = pairs[k][1];
        const key = vcarveEdgeKey(ea, eb);
        const prev = edgeCounts.get(key);
        if (prev) prev.count += 1;
        else edgeCounts.set(key, { a: ea, b: eb, count: 1 });
      }
    }

    const nextTris: [number, number, number][] = [];
    for (let ti = 0; ti < tris.length; ti++) {
      if (!badSet.has(ti)) nextTris.push(tris[ti]);
    }
    for (const e of edgeCounts.values()) {
      if (e.count !== 1) continue;
      const o = vcarveOrient2(verts[e.a].nx, verts[e.a].ny, verts[e.b].nx, verts[e.b].ny, p.nx, p.ny);
      if (o > 1e-13) {
        nextTris.push([e.a, e.b, pi]);
      }
    }
    tris.length = 0;
    for (let ti = 0; ti < nextTris.length; ti++) tris.push(nextTris[ti]);
  }

  // Recover every boundary constraint segment (outer + all inner holes)
  const constrainedSet = new Set<string>();
  for (let ci = 0; ci < constraints.length; ci++) {
    const [u, v] = constraints[ci];
    constrainedSet.add(vcarveEdgeKey(u, v));
    vcarveRecoverConstraintEdge(tris, verts, u, v);
  }

  // Remove super-triangle vertices and filter strictly to triangles inside `contours`
  verts.length = nB;
  const interior: [number, number, number][] = [];
  for (let ti = 0; ti < tris.length; ti++) {
    const [i0, i1, i2] = tris[ti];
    if (i0 >= nB || i1 >= nB || i2 >= nB) continue;
    const v0 = verts[i0];
    const v1 = verts[i1];
    const v2 = verts[i2];
    const area2 = vcarveOrient2(v0.x, v0.y, v1.x, v1.y, v2.x, v2.y);
    if (Math.abs(area2) <= 1e-10) continue;
    const cx = (v0.x + v1.x + v2.x) / 3;
    const cy = (v0.y + v1.y + v2.y) / 3;
    if (!vcarvePointInContours(cx, cy, contours)) continue;
    interior.push(area2 > 0 ? [i0, i1, i2] : [i0, i2, i1]);
  }

  vcarveLawsonFlipPass(interior, verts, constrainedSet);
  return interior;
}

function vcarveInsertInteriorPoint(
  tris: [number, number, number][],
  verts: VCarveVert2D[],
  constrainedEdges: ReadonlySet<string>,
  pt: VCarveVert2D,
): number {
  let hostIdx = -1;
  for (let ti = 0; ti < tris.length; ti++) {
    const [i0, i1, i2] = tris[ti];
    if (vcarvePointInTriNorm(pt.nx, pt.ny, verts[i0], verts[i1], verts[i2], 1e-10)) {
      hostIdx = ti;
      break;
    }
  }
  if (hostIdx < 0) return -1;

  const [i0, i1, i2] = tris[hostIdx];
  const triVerts: readonly [number, number, number] = [i0, i1, i2];
  // Check whether `pt` lies on one of the triangle's 3 edges
  for (let k = 0; k < 3; k++) {
    const a = triVerts[k];
    const b = triVerts[(k + 1) % 3];
    const c = triVerts[(k + 2) % 3];
    const va = verts[a];
    const vb = verts[b];
    const eLen = Math.hypot(vb.nx - va.nx, vb.ny - va.ny);
    if (eLen < 1e-12) continue;
    const o = Math.abs(vcarveOrient2(va.nx, va.ny, vb.nx, vb.ny, pt.nx, pt.ny));
    if (o / eLen < 1e-6) {
      const key = vcarveEdgeKey(a, b);
      if (constrainedEdges.has(key)) return -1;
      // Find adjacent interior triangle sharing edge (b, a)
      let oppIdx = -1;
      let oppVert = -1;
      for (let ti = 0; ti < tris.length; ti++) {
        if (ti === hostIdx) continue;
        const t = tris[ti];
        for (let m = 0; m < 3; m++) {
          if (t[m] === b && t[(m + 1) % 3] === a) {
            oppIdx = ti;
            oppVert = t[(m + 2) % 3];
            break;
          }
        }
        if (oppIdx >= 0) break;
      }
      if (oppIdx < 0) return -1;
      const pIdx = verts.length;
      verts.push(pt);
      tris[hostIdx] = [a, pIdx, c];
      tris.push([pIdx, b, c]);
      tris[oppIdx] = [b, pIdx, oppVert];
      tris.push([pIdx, a, oppVert]);
      return pIdx;
    }
  }

  // Strictly interior to `hostIdx`: split into 3 CCW triangles
  const pIdx = verts.length;
  verts.push(pt);
  tris[hostIdx] = [i0, i1, pIdx];
  tris.push([i1, i2, pIdx]);
  tris.push([i2, i0, pIdx]);
  return pIdx;
}

// ─── Public API 2: True 3D Medial-Axis V-Carve Engraving ─────────────────────

/**
 * Generates a true 3D Medial-Axis V-Bit engraving trough B-Rep with sharp-cornered chiseled
 * ramps from closed 2D glyph contours (outer + optional inner hole contours), mapped onto
 * either a planar or curved NURBS face.
 */
export function buildMedialAxisVCarve(req: MedialAxisVCarveRequest): MedialAxisVCarveResult {
  if (!req || !Array.isArray(req.contours) || req.contours.length === 0) {
    eqSurfFail('MedialAxisVCarveRequest requires at least one closed 2D contour');
  }
  if (typeof req.vBitAngleDeg !== 'number' || !Number.isFinite(req.vBitAngleDeg) || req.vBitAngleDeg <= 5 || req.vBitAngleDeg >= 175) {
    eqSurfFail('vBitAngleDeg must be in (5, 175) degrees');
  }
  if (req.maxDepthMM !== undefined && (typeof req.maxDepthMM !== 'number' || !Number.isFinite(req.maxDepthMM) || req.maxDepthMM <= 0)) {
    eqSurfFail('maxDepthMM must be a positive finite number');
  }
  if (req.medialStepMM !== undefined && (typeof req.medialStepMM !== 'number' || !Number.isFinite(req.medialStepMM) || req.medialStepMM <= 0)) {
    eqSurfFail('medialStepMM must be a positive finite number');
  }
  if (
    req.sharpCornerAngleDeg !== undefined
    && (typeof req.sharpCornerAngleDeg !== 'number' || !Number.isFinite(req.sharpCornerAngleDeg) || req.sharpCornerAngleDeg <= 0 || req.sharpCornerAngleDeg >= 180)
  ) {
    eqSurfFail('sharpCornerAngleDeg must be finite and in (0, 180) degrees');
  }

  const target: VCarveSurfaceTarget = req.targetSurface ?? { kind: 'planar', zOffsetMM: 0 };
  vcarveValidateTargetSurface(target);
  const halfAngleRad = (req.vBitAngleDeg * 0.5 * Math.PI) / 180;
  const tanHalf = Math.tan(halfAngleRad);
  const maxDepthCap = req.maxDepthMM ?? Infinity;
  const sharpLimitDeg = req.sharpCornerAngleDeg ?? 155;

  // Validate contours & collect edges + bounding box + perimeter metrics
  const cleanedContours: (readonly (readonly [number, number])[])[] = [];
  const edges: VCarveEdge2D[] = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let totalPerimeter = 0;
  let minEdgeLen = Infinity;

  for (let c = 0; c < req.contours.length; c++) {
    const rawRing = req.contours[c];
    if (!Array.isArray(rawRing) || rawRing.length < 3) {
      eqSurfFail(`Contour ${c} must have at least 3 vertices`);
    }
    const ring: [number, number][] = [];
    for (let i = 0; i < rawRing.length; i++) {
      const p = rawRing[i];
      if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
        eqSurfFail(`Contour ${c} vertex ${i} contains non-finite coordinate`);
      }
      const prev = ring.length > 0 ? ring[ring.length - 1] : null;
      if (prev && Math.hypot(p[0] - prev[0], p[1] - prev[1]) <= 1e-9) continue;
      ring.push([p[0], p[1]]);
    }
    if (ring.length >= 2 && Math.hypot(ring[0][0] - ring[ring.length - 1][0], ring[0][1] - ring[ring.length - 1][1]) <= 1e-9) {
      ring.pop();
    }
    if (ring.length < 3) {
      eqSurfFail(`Contour ${c} must have at least 3 distinct vertices`);
    }
    cleanedContours.push(ring);
    for (let i = 0; i < ring.length; i++) {
      const p0 = ring[i];
      const p1 = ring[(i + 1) % ring.length];
      if (p0[0] < minX) minX = p0[0];
      if (p0[0] > maxX) maxX = p0[0];
      if (p0[1] < minY) minY = p0[1];
      if (p0[1] > maxY) maxY = p0[1];
      const eLen = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
      totalPerimeter += eLen;
      if (eLen > 1e-9 && eLen < minEdgeLen) minEdgeLen = eLen;
      edges.push({
        x0: p0[0],
        y0: p0[1],
        x1: p1[0],
        y1: p1[1],
        contourIdx: c,
        edgeIdx: i,
      });
    }
  }

  const diag = Math.hypot(maxX - minX, maxY - minY);
  if (diag < 1e-6) eqSurfFail('Contours have degenerate bounding box');

  const outerRing = cleanedContours[0];
  const outerArea = vcarveSignedArea(outerRing);
  if (Math.abs(outerArea) < 1e-8) eqSurfFail('Outer contour has zero area');
  const outerIsCCW = outerArea > 0;

  const span = Math.max(maxX - minX, maxY - minY, 1e-6);
  const toNorm = (x: number, y: number): readonly [number, number] => [(x - minX) / span, (y - minY) / span];

  // Step 1: Subdivide boundary contours (outer + all inner holes) adaptively while keeping all original corners exact (#3700)
  const rawSampleStep = req.medialStepMM ?? Math.max(0.5, Math.min(minEdgeLen * 0.5, diag / 24));
  const sampleStep = Math.max(rawSampleStep, totalPerimeter / 240);

  const verts: VCarveVert2D[] = [];
  const constraints: [number, number][] = [];
  const constrainedEdges = new Set<string>();

  for (let c = 0; c < cleanedContours.length; c++) {
    const ring = cleanedContours[c];
    const ringVertIndices: number[] = [];
    for (let i = 0; i < ring.length; i++) {
      const p0 = ring[i];
      const p1 = ring[(i + 1) % ring.length];
      const eLen = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
      const segCount = Math.max(1, Math.min(48, Math.ceil(eLen / sampleStep)));
      for (let s = 0; s < segCount; s++) {
        const t = s / segCount;
        const x = p0[0] + (p1[0] - p0[0]) * t;
        const y = p0[1] + (p1[1] - p0[1]) * t;
        const [nx, ny] = toNorm(x, y);
        ringVertIndices.push(verts.length);
        verts.push({ x, y, nx, ny, isBoundary: true });
      }
    }
    for (let i = 0; i < ringVertIndices.length; i++) {
      const a = ringVertIndices[i];
      const b = ringVertIndices[(i + 1) % ringVertIndices.length];
      constraints.push([a, b]);
      constrainedEdges.add(vcarveEdgeKey(a, b));
    }
  }
  const nBoundary = verts.length;

  // Step 2: Build hole-aware 2D Constrained Delaunay Triangulation strictly inside `cleanedContours`
  const interiorTris = vcarveBuildConstrainedDelaunay2D(verts, constraints, cleanedContours);
  if (interiorTris.length === 0) {
    eqSurfFail('Contours produced no valid interior V-carve triangulation');
  }

  // Step 3: Extract sharp convex corner tips + medial-axis spine candidates
  // (corner bisector ridge peaks + Voronoi-Delaunay interior triangle circumcenters)
  const medialNodes: VCarveMedialNode[] = [];
  const spineCandidates: { readonly x: number; readonly y: number; readonly r: number }[] = [];
  let sharpCornerCount = 0;
  let maxCarveDepth = 0;

  for (let i = 0; i < outerRing.length; i++) {
    const prev = outerRing[(i - 1 + outerRing.length) % outerRing.length];
    const curr = outerRing[i];
    const next = outerRing[(i + 1) % outerRing.length];

    const u1x = prev[0] - curr[0];
    const u1y = prev[1] - curr[1];
    const l1 = Math.hypot(u1x, u1y);
    const u2x = next[0] - curr[0];
    const u2y = next[1] - curr[1];
    const l2 = Math.hypot(u2x, u2y);
    if (l1 < 1e-9 || l2 < 1e-9) continue;

    const d1x = u1x / l1;
    const d1y = u1y / l1;
    const d2x = u2x / l2;
    const d2y = u2y / l2;

    const cross = d2x * d1y - d2y * d1x;
    const isConvex = outerIsCCW ? cross > 1e-6 : cross < -1e-6;
    const dotVal = Math.max(-1, Math.min(1, d1x * d2x + d1y * d2y));
    const angleDeg = (Math.acos(dotVal) * 180) / Math.PI;
    const isSharp = isConvex && angleDeg <= sharpLimitDeg;

    if (isSharp) {
      sharpCornerCount++;
      medialNodes.push({
        point2D: [curr[0], curr[1]],
        inscribedRadiusMM: 0,
        carveDepthMM: 0,
        point3D: vcarveMapTo3D(curr[0], curr[1], 0, target, minX, maxX, minY, maxY),
        isSharpCornerTip: true,
      });
    }

    // March inward along angle bisector and refine exact local maximal inscribed disk peak
    let bx = d1x + d2x;
    let by = d1y + d2y;
    const bLen = Math.hypot(bx, by);
    if (bLen > 1e-6 && isConvex) {
      bx /= bLen;
      by /= bLen;
      const marchStep = Math.max(0.1, Math.min(sampleStep * 0.5, diag / 100));
      let bestS = 0;
      let bestR = 0;
      let peakBracketHi = marchStep;
      for (let s = 1; s <= 160; s++) {
        const distAlong = s * marchStep;
        const px = curr[0] + bx * distAlong;
        const py = curr[1] + by * distAlong;
        if (!vcarvePointInContours(px, py, cleanedContours)) {
          peakBracketHi = distAlong;
          break;
        }
        const r = vcarveMinDistToEdges(px, py, edges);
        if (r >= bestR - 1e-9) {
          bestR = r;
          bestS = distAlong;
          peakBracketHi = distAlong + marchStep;
        } else {
          peakBracketHi = distAlong;
          break;
        }
      }
      if (bestR > 1e-4) {
        // 1D golden-section polish around bestS to capture exact medial ridge radius
        let lo = Math.max(0, bestS - marchStep);
        let hi = peakBracketHi;
        const phi = 0.6180339887498949;
        for (let iter = 0; iter < 16; iter++) {
          const m1 = hi - phi * (hi - lo);
          const m2 = lo + phi * (hi - lo);
          const p1x = curr[0] + bx * m1;
          const p1y = curr[1] + by * m1;
          const p2x = curr[0] + bx * m2;
          const p2y = curr[1] + by * m2;
          const r1 = vcarvePointInContours(p1x, p1y, cleanedContours) ? vcarveMinDistToEdges(p1x, p1y, edges) : -1;
          const r2 = vcarvePointInContours(p2x, p2y, cleanedContours) ? vcarveMinDistToEdges(p2x, p2y, edges) : -1;
          if (r1 > r2) hi = m2;
          else lo = m1;
        }
        const midS = 0.5 * (lo + hi);
        const mx = curr[0] + bx * midS;
        const my = curr[1] + by * midS;
        const mr = vcarvePointInContours(mx, my, cleanedContours) ? vcarveMinDistToEdges(mx, my, edges) : bestR;
        const finalX = mr >= bestR ? mx : curr[0] + bx * bestS;
        const finalY = mr >= bestR ? my : curr[1] + by * bestS;
        const finalR = Math.max(bestR, mr);
        spineCandidates.push({ x: finalX, y: finalY, r: finalR });
      }
    }
  }

  // Extract Voronoi-Delaunay medial-axis vertices from interior CDT triangle circumcenters
  const minClearance = Math.max(1e-3, sampleStep * 0.08);
  for (let ti = 0; ti < interiorTris.length; ti++) {
    const [i0, i1, i2] = interiorTris[ti];
    const v0 = verts[i0];
    const v1 = verts[i1];
    const v2 = verts[i2];
    const cc = vcarveCircumcenter2D(v0.x, v0.y, v1.x, v1.y, v2.x, v2.y);
    if (cc && vcarvePointInContours(cc[0], cc[1], cleanedContours)) {
      const r = vcarveMinDistToEdges(cc[0], cc[1], edges);
      if (r >= minClearance) {
        spineCandidates.push({ x: cc[0], y: cc[1], r });
        continue;
      }
    }
    const cx = (v0.x + v1.x + v2.x) / 3;
    const cy = (v0.y + v1.y + v2.y) / 3;
    const rc = vcarveMinDistToEdges(cx, cy, edges);
    if (rc >= minClearance) {
      spineCandidates.push({ x: cx, y: cy, r: rc });
    }
  }

  // Fallback if all interior triangles were ultra-narrow
  if (spineCandidates.length === 0) {
    const [i0, i1, i2] = interiorTris[0];
    const cx = (verts[i0].x + verts[i1].x + verts[i2].x) / 3;
    const cy = (verts[i0].y + verts[i1].y + verts[i2].y) / 3;
    const rc = Math.max(1e-4, vcarveMinDistToEdges(cx, cy, edges));
    spineCandidates.push({ x: cx, y: cy, r: rc });
  }

  // Sort by inscribed radius descending so true ridge peaks win deduplication
  spineCandidates.sort((a, b) => b.r - a.r);
  const dedupTol = Math.max(sampleStep * 0.28, 1e-3);
  const acceptedSpine: { readonly x: number; readonly y: number; readonly r: number }[] = [];
  for (let i = 0; i < spineCandidates.length; i++) {
    const cand = spineCandidates[i];
    let tooClose = false;
    for (let j = 0; j < acceptedSpine.length; j++) {
      if (Math.hypot(cand.x - acceptedSpine[j].x, cand.y - acceptedSpine[j].y) < dedupTol) {
        tooClose = true;
        break;
      }
    }
    if (!tooClose) acceptedSpine.push(cand);
  }

  // Step 4: Insert accepted medial-axis spine vertices into the interior triangulation + Lawson constrained flips
  for (let i = 0; i < acceptedSpine.length; i++) {
    const sp = acceptedSpine[i];
    const [nx, ny] = toNorm(sp.x, sp.y);
    const insertedIdx = vcarveInsertInteriorPoint(
      interiorTris,
      verts,
      constrainedEdges,
      { x: sp.x, y: sp.y, nx, ny, isBoundary: false },
    );
    const depth = Math.min(maxDepthCap, sp.r / tanHalf);
    if (depth > maxCarveDepth) maxCarveDepth = depth;
    if (insertedIdx >= 0) {
      medialNodes.push({
        point2D: [sp.x, sp.y],
        inscribedRadiusMM: sp.r,
        carveDepthMM: depth,
        point3D: vcarveMapTo3D(sp.x, sp.y, depth, target, minX, maxX, minY, maxY),
        isSharpCornerTip: false,
      });
    }
  }
  vcarveLawsonFlipPass(interiorTris, verts, constrainedEdges);

  // Step 5: Evaluate exact per-vertex depths, compact referenced vertices, integrate exact prism volume & map to 3D
  const vertDepths = new Float64Array(verts.length);
  for (let i = nBoundary; i < verts.length; i++) {
    const r = vcarveMinDistToEdges(verts[i].x, verts[i].y, edges);
    const d = Math.min(maxDepthCap, r / tanHalf);
    vertDepths[i] = d;
    if (d > maxCarveDepth) maxCarveDepth = d;
  }

  const compactMap = new Int32Array(verts.length).fill(-1);
  const posList: number[] = [];
  const idxList: number[] = [];
  let removedVol = 0;

  const ensureCompactVertex = (origIdx: number): number => {
    let cid = compactMap[origIdx];
    if (cid >= 0) return cid;
    cid = posList.length / 3;
    compactMap[origIdx] = cid;
    const v = verts[origIdx];
    const p3 = vcarveMapTo3D(v.x, v.y, vertDepths[origIdx], target, minX, maxX, minY, maxY);
    posList.push(p3[0], p3[1], p3[2]);
    return cid;
  };

  for (let ti = 0; ti < interiorTris.length; ti++) {
    const [i0, i1, i2] = interiorTris[ti];
    const v0 = verts[i0];
    const v1 = verts[i1];
    const v2 = verts[i2];
    const area2 = vcarveOrient2(v0.x, v0.y, v1.x, v1.y, v2.x, v2.y);
    if (area2 <= 1e-10) continue;
    const triArea2D = 0.5 * area2;
    const avgDepth = (vertDepths[i0] + vertDepths[i1] + vertDepths[i2]) / 3;
    removedVol += triArea2D * avgDepth;
    idxList.push(ensureCompactVertex(i0), ensureCompactVertex(i1), ensureCompactVertex(i2));
  }

  const positions = new Float64Array(posList);
  const indices = new Uint32Array(idxList);
  const brep = vcarveBuildFacetedBrep(positions, indices, req.id ?? 'vcarve_trough_brep');
  const checkReport = checkBrep(brep, { strict: true });

  return {
    brep,
    medialSpine: medialNodes,
    sharpCornerCount,
    maxCarveDepthMM: maxCarveDepth,
    removedVolumeEstimateMM3: removedVol,
    troughMesh: {
      positions,
      indices,
      triangleCount: indices.length / 3,
    },
    valid: checkReport.valid,
    checkReport,
  };
}
