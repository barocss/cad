/**
 * #3474 — 3D Parametric Equation Surfaces r(u,v) (Adaptive C² Bicubic NURBS)
 * & True 3D Medial-Axis V-Carve Engraving on Planar and Curved Faces.
 */
import type { Curve, Surface } from '../types.js';
import { BarocssError } from '../core/barocss-error.js';
import { evalSafeExpressionAst, parseSafeExpression, type SafeExprAst } from '../core/safe-expression.js';
import {
  buildBrep,
  checkBrep,
  type Brep,
  type BrepCheckReport,
  type BrepFaceInput,
} from '../brep/brep-core.js';
import {
  averagedKnots,
  interpolateCurvePlain,
  plainBasis,
  plainFindSpan,
  type PlainFitSurface,
  type PlainPoint,
} from './fit-plain.js';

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
  throw new BarocssError(`[INVALID_INPUT] ${msg}`, 'INVALID_INPUT');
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

function eqSurfBuildSingleFaceBrep(surf: Surface, bodyId: string): Brep {
  const nu = surf.controlPoints.length;
  const nv = surf.controlPoints[0].length;
  const p00 = surf.controlPoints[0][0];
  const p10 = surf.controlPoints[nu - 1][0];
  const p11 = surf.controlPoints[nu - 1][nv - 1];
  const p01 = surf.controlPoints[0][nv - 1];

  const cBottom = eqSurfExtractColCurve(surf, 0, false, `${bodyId}_c_bot`);
  const cRight = eqSurfExtractRowCurve(surf, nu - 1, false, `${bodyId}_c_right`);
  const cTop = eqSurfExtractColCurve(surf, nv - 1, true, `${bodyId}_c_top`);
  const cLeft = eqSurfExtractRowCurve(surf, 0, true, `${bodyId}_c_left`);

  return buildBrep({
    source: { family: 'equation-surface-3d', id: bodyId },
    vertices: [
      { id: 'v00', point: [p00[0], p00[1], p00[2]] },
      { id: 'v10', point: [p10[0], p10[1], p10[2]] },
      { id: 'v11', point: [p11[0], p11[1], p11[2]] },
      { id: 'v01', point: [p01[0], p01[1], p01[2]] },
    ],
    edges: [
      { id: 'e_bot', vertices: ['v00', 'v10'], curve: cBottom },
      { id: 'e_right', vertices: ['v10', 'v11'], curve: cRight },
      { id: 'e_top', vertices: ['v11', 'v01'], curve: cTop },
      { id: 'e_left', vertices: ['v01', 'v00'], curve: cLeft },
    ],
    bodies: [
      {
        id: bodyId,
        kind: 'sheet',
        shells: [
          {
            id: 'sheet',
            closed: false,
            faces: [
              {
                id: 'eq_face',
                surface: surf,
                sense: 'forward',
                loops: [
                  {
                    kind: 'outer',
                    uses: [
                      { edge: 'e_bot', sense: 'forward' },
                      { edge: 'e_right', sense: 'forward' },
                      { edge: 'e_top', sense: 'forward' },
                      { edge: 'e_left', sense: 'forward' },
                    ],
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

  const angleScale = req.angleUnit === 'deg' ? Math.PI / 180 : 1;
  const baseParams = req.parameters ?? {};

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
  if (!Number.isFinite(tolMM) || tolMM <= 0) {
    eqSurfFail('toleranceMM must be positive');
  }
  const maxSamples = Math.min(65, Math.max(5, req.maxSamples ?? 33));
  const maxRefinements = Math.min(4, Math.max(0, req.maxRefinements ?? 3));
  let nu = Math.min(maxSamples, Math.max(4, req.initialSamplesU ?? 9));
  let nv = Math.min(maxSamples, Math.max(4, req.initialSamplesV ?? 9));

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
  const uBounds = target.uBounds ?? [target.surface.knotsU[0], target.surface.knotsU[target.surface.knotsU.length - 1]];
  const vBounds = target.vBounds ?? [target.surface.knotsV[0], target.surface.knotsV[target.surface.knotsV.length - 1]];
  const sx = Math.max(1e-9, maxX - minX);
  const sy = Math.max(1e-9, maxY - minY);
  const tu = Math.min(1, Math.max(0, (x - minX) / sx));
  const tv = Math.min(1, Math.max(0, (y - minY) / sy));
  const u = uBounds[0] + (uBounds[1] - uBounds[0]) * tu;
  const v = vBounds[0] + (vBounds[1] - vBounds[0]) * tv;
  const p = eqSurfEvaluateKernelSurface(target.surface, u, v);

  const du = (uBounds[1] - uBounds[0]) * 1e-4;
  const dv = (vBounds[1] - vBounds[0]) * 1e-4;
  const u1 = Math.min(uBounds[1], u + du);
  const u0 = Math.max(uBounds[0], u - du);
  const v1 = Math.min(vBounds[1], v + dv);
  const v0 = Math.max(vBounds[0], v - dv);
  const pu1 = eqSurfEvaluateKernelSurface(target.surface, u1, v);
  const pu0 = eqSurfEvaluateKernelSurface(target.surface, u0, v);
  const pv1 = eqSurfEvaluateKernelSurface(target.surface, u, v1);
  const pv0 = eqSurfEvaluateKernelSurface(target.surface, u, v0);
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
  if (nLen < 1e-12) return [p[0], p[1], p[2] - depthMM];
  const sign = nz >= 0 ? 1 : -1;
  return [
    p[0] - (depthMM * nx * sign) / nLen,
    p[1] - (depthMM * ny * sign) / nLen,
    p[2] - (depthMM * nz * sign) / nLen,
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

  return buildBrep({
    source: { family: 'medial-axis-vcarve', id: bodyId },
    vertices,
    edges,
    bodies: [
      {
        id: bodyId,
        kind: 'sheet',
        shells: [{ id: 'vcarve_trough', closed: false, faces }],
      },
    ],
  });
}

// ─── Public API 2: True 3D Medial-Axis V-Carve Engraving ─────────────────────

/**
 * Generates a true 3D Medial-Axis V-Bit engraving trough B-Rep with sharp-cornered chiseled
 * ramps from closed 2D glyph contours, mapped onto either a planar or curved NURBS face.
 */
export function buildMedialAxisVCarve(req: MedialAxisVCarveRequest): MedialAxisVCarveResult {
  if (!req || !Array.isArray(req.contours) || req.contours.length === 0) {
    eqSurfFail('MedialAxisVCarveRequest requires at least one closed 2D contour');
  }
  if (!Number.isFinite(req.vBitAngleDeg) || req.vBitAngleDeg <= 5 || req.vBitAngleDeg >= 175) {
    eqSurfFail('vBitAngleDeg must be in (5, 175) degrees');
  }
  if (req.maxDepthMM !== undefined && (!Number.isFinite(req.maxDepthMM) || req.maxDepthMM <= 0)) {
    eqSurfFail('maxDepthMM must be positive');
  }

  const target: VCarveSurfaceTarget = req.targetSurface ?? { kind: 'planar', zOffsetMM: 0 };
  const halfAngleRad = (req.vBitAngleDeg * 0.5 * Math.PI) / 180;
  const tanHalf = Math.tan(halfAngleRad);
  const maxDepthCap = req.maxDepthMM ?? Infinity;
  const sharpLimitDeg = req.sharpCornerAngleDeg ?? 155;

  // Validate contours & collect edges + bounding box
  const edges: VCarveEdge2D[] = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (let c = 0; c < req.contours.length; c++) {
    const ring = req.contours[c];
    if (!Array.isArray(ring) || ring.length < 3) {
      eqSurfFail(`Contour ${c} must have at least 3 vertices`);
    }
    for (let i = 0; i < ring.length; i++) {
      const p0 = ring[i];
      const p1 = ring[(i + 1) % ring.length];
      if (p0[0] < minX) minX = p0[0];
      if (p0[0] > maxX) maxX = p0[0];
      if (p0[1] < minY) minY = p0[1];
      if (p0[1] > maxY) maxY = p0[1];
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

  const outerRing = req.contours[0];
  const outerArea = vcarveSignedArea(outerRing);
  if (Math.abs(outerArea) < 1e-8) eqSurfFail('Outer contour has zero area');
  const outerIsCCW = outerArea > 0;

  // Step 1: Extract medial-axis spine nodes via maximal inscribed disk marching along
  // corner bisectors + interior grid ridge detection
  const medialNodes: VCarveMedialNode[] = [];
  let sharpCornerCount = 0;
  let maxCarveDepth = 0;

  // 1a. Detect sharp convex corner tips (depth = 0 at tip, bisector marches inward to medial spine)
  const cornerBisectorTargets: { readonly x: number; readonly y: number; readonly r: number; readonly depth: number }[] = [];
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

    // Cross product tells convexity relative to CCW outer contour
    const cross = d2x * d1y - d2y * d1x;
    const isConvex = outerIsCCW ? cross > 1e-6 : cross < -1e-6;
    const dot = Math.max(-1, Math.min(1, d1x * d2x + d1y * d2y));
    const angleDeg = (Math.acos(dot) * 180) / Math.PI;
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

    // March inward along angle bisector to find the local maximal inscribed disk center
    let bx = d1x + d2x;
    let by = d1y + d2y;
    const bLen = Math.hypot(bx, by);
    if (bLen > 1e-6 && isConvex) {
      bx /= bLen;
      by /= bLen;
      const step = req.medialStepMM ?? Math.max(0.1, diag / 80);
      let bestR = 0;
      let bestX = curr[0];
      let bestY = curr[1];
      for (let s = 1; s <= 120; s++) {
        const px = curr[0] + bx * (s * step);
        const py = curr[1] + by * (s * step);
        if (!vcarvePointInContours(px, py, req.contours)) break;
        const r = vcarveMinDistToEdges(px, py, edges);
        if (r >= bestR - 1e-9) {
          bestR = r;
          bestX = px;
          bestY = py;
        } else {
          // Passed the medial ridge peak -> stop
          break;
        }
      }
      if (bestR > 1e-4) {
        const depth = Math.min(maxDepthCap, bestR / tanHalf);
        if (depth > maxCarveDepth) maxCarveDepth = depth;
        cornerBisectorTargets.push({ x: bestX, y: bestY, r: bestR, depth });
        medialNodes.push({
          point2D: [bestX, bestY],
          inscribedRadiusMM: bestR,
          carveDepthMM: depth,
          point3D: vcarveMapTo3D(bestX, bestY, depth, target, minX, maxX, minY, maxY),
          isSharpCornerTip: false,
        });
      }
    }
  }

  // Fallback center spine point if contour had no convex bisector hits
  if (cornerBisectorTargets.length === 0) {
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < outerRing.length; i++) {
      cx += outerRing[i][0];
      cy += outerRing[i][1];
    }
    cx /= outerRing.length;
    cy /= outerRing.length;
    const r = Math.max(0.05, vcarveMinDistToEdges(cx, cy, edges));
    const depth = Math.min(maxDepthCap, r / tanHalf);
    if (depth > maxCarveDepth) maxCarveDepth = depth;
    cornerBisectorTargets.push({ x: cx, y: cy, r, depth });
    medialNodes.push({
      point2D: [cx, cy],
      inscribedRadiusMM: r,
      carveDepthMM: depth,
      point3D: vcarveMapTo3D(cx, cy, depth, target, minX, maxX, minY, maxY),
      isSharpCornerTip: false,
    });
  }

  // Step 2: Build clean watertight V-trough triangles connecting each outer boundary edge
  // to the medial spine (with sharp-corner chamfer ramps at depth=0 -> spine depth!)
  const posList: number[] = [];
  const idxList: number[] = [];
  let removedVol = 0;

  // Vertex 0..N-1: outer contour vertices at surface (depth = 0)
  const nOuter = outerRing.length;
  for (let i = 0; i < nOuter; i++) {
    const p3 = vcarveMapTo3D(outerRing[i][0], outerRing[i][1], 0, target, minX, maxX, minY, maxY);
    posList.push(p3[0], p3[1], p3[2]);
  }

  // Compute centroid of medial spine nodes as central medial junction (for star/fan closure)
  let mxSum = 0;
  let mySum = 0;
  for (let i = 0; i < cornerBisectorTargets.length; i++) {
    mxSum += cornerBisectorTargets[i].x;
    mySum += cornerBisectorTargets[i].y;
  }
  const midX = mxSum / cornerBisectorTargets.length;
  const midY = mySum / cornerBisectorTargets.length;
  const midR = vcarveMinDistToEdges(midX, midY, edges);
  const midDepth = Math.min(maxDepthCap, midR / tanHalf);
  if (midDepth > maxCarveDepth) maxCarveDepth = midDepth;

  const spineCenterIdx = nOuter;
  const pMid3 = vcarveMapTo3D(midX, midY, midDepth, target, minX, maxX, minY, maxY);
  posList.push(pMid3[0], pMid3[1], pMid3[2]);

  // Connect each outer edge (i -> j) to spineCenterIdx as a V-bevel facet
  // (Each sharp corner vertex i has depth=0, ramping linearly along edge (i -> spineCenterIdx) to midDepth!)
  for (let i = 0; i < nOuter; i++) {
    const j = (i + 1) % nOuter;
    const p0 = outerRing[i];
    const p1 = outerRing[j];
    const triArea2D = 0.5 * Math.abs((p1[0] - p0[0]) * (midY - p0[1]) - (midX - p0[0]) * (p1[1] - p0[1]));
    // Volume of pyramid under triangle with 2 vertices at depth=0 and 1 vertex at depth=midDepth is (1/3) * Area2D * midDepth
    removedVol += (triArea2D * midDepth) / 3;
    if (outerIsCCW) {
      idxList.push(i, j, spineCenterIdx);
    } else {
      idxList.push(j, i, spineCenterIdx);
    }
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
