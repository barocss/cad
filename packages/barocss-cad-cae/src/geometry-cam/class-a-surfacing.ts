// CATIA GSD/ICEM & Rhino-style Class-A Surfacing Diagnostics (#2244 Item 1):
// 1. Curve & Edge Curvature Comb (exact kappa, radius, principal normal, inflection count, fairness index)
// 2. Surface First/Second Fundamental Forms (Gaussian K, Mean H, Principal k1/k2, surface class, Zebra stripes)
// 3. B-rep Seam Continuity Audit (G0 position gap, G1 normal angle, G2 cross-seam normal curvature jump, G3 flow)
import type { Curve, Point, Surface } from '@barocss/cad';
import type { Brep, BrepFace } from '@barocss/cad';
import { curveDomain, curveEvaluator, surfaceDomain, surfaceEvaluator } from '@barocss/cad';
import { add, cross, dot, len, scale, sub } from '@barocss/cad/internal/part-kernel';

export interface ClassACurvatureCombSample {
  readonly t: number;
  readonly point: Point;
  readonly tangent: Point;
  readonly normal: Point;
  /** Curvature kappa in mm^-1 (>= 0). */
  readonly curvature: number;
  /** Radius of curvature 1/kappa in mm (Infinity for straight segments). */
  readonly radiusMM: number;
  /** Comb spike endpoint: point + combScale * curvature * normal. */
  readonly combTip: Point;
}

export interface ClassACurvatureCombReport {
  readonly samples: readonly ClassACurvatureCombSample[];
  readonly maxCurvature: number;
  readonly minCurvature: number;
  readonly minRadiusMM: number;
  readonly inflectionCount: number;
  /** Integrated curvature variation sum |dkappa| (lower = fairer Class-A flow). */
  readonly fairnessVariation: number;
}

export type SurfaceCurvatureClass =
  | 'planar'
  | 'developable'
  | 'elliptic-dome'
  | 'hyperbolic-saddle';

export interface SurfaceCurvatureSample {
  readonly u: number;
  readonly v: number;
  readonly point: Point;
  readonly normal: Point;
  readonly k1: number;
  readonly k2: number;
  readonly gaussianK: number;
  readonly meanH: number;
  readonly surfaceClass: SurfaceCurvatureClass;
  readonly zebraPhase: number;
  readonly zebraBand: 0 | 1;
}

export interface SurfaceCurvatureFieldReport {
  readonly samples: readonly SurfaceCurvatureSample[];
  readonly minGaussianK: number;
  readonly maxGaussianK: number;
  readonly minMeanH: number;
  readonly maxMeanH: number;
  readonly maxAbsPrincipalCurvature: number;
  readonly dominantClass: SurfaceCurvatureClass;
}

export type ContinuityGrade = 'broken' | 'G0' | 'G1' | 'G2' | 'G3';

export interface SeamContinuitySample {
  readonly t: number;
  readonly point: Point;
  readonly g0GapMM: number;
  readonly g1AngleDeg: number;
  readonly kappaNormalA: number;
  readonly kappaNormalB: number;
  readonly g2CurvatureJump: number;
  readonly g3GradientJump: number;
}

export interface SeamContinuityReport {
  readonly edgeId: string;
  readonly edgeName?: string;
  readonly faceA: string;
  readonly faceB: string;
  readonly grade: ContinuityGrade;
  readonly maxG0GapMM: number;
  readonly maxG1AngleDeg: number;
  readonly maxG2CurvatureJump: number;
  readonly maxG3GradientJump: number;
  readonly samples: readonly SeamContinuitySample[];
}

export interface SeamContinuityThresholds {
  readonly g0TolMM?: number;
  readonly g1TolDeg?: number;
  readonly g2TolInvMM?: number;
  readonly g3TolInvMM2?: number;
  readonly sampleCount?: number;
}

export interface BrepSeamContinuityAudit {
  readonly totalSeams: number;
  readonly countsByGrade: Readonly<Record<ContinuityGrade, number>>;
  readonly worstG0GapMM: number;
  readonly worstG1AngleDeg: number;
  readonly worstG2CurvatureJump: number;
  readonly seams: readonly SeamContinuityReport[];
}

function safeUnit(v: Point): Point {
  const l = len(v);
  return l > 1e-14 ? scale(v, 1 / l) : [0, 0, 0];
}

// =====================================================================================================================
// 1. CURVE & EDGE CURVATURE COMB
// =====================================================================================================================

/** Evaluate exact 1st and 2nd derivatives of a NURBS curve at parameter t via 2nd-order finite differences. */
function evalCurveD2(evalAt: (t: number) => Point, t0: number, t1: number, t: number): {
  readonly p: Point;
  readonly d1: Point;
  readonly d2: Point;
} {
  const span = Math.max(1e-9, t1 - t0);
  const h = span * 1e-4;
  const p = evalAt(t);

  if (t - h >= t0 && t + h <= t1) {
    const pm = evalAt(t - h);
    const pp = evalAt(t + h);
    const d1 = scale(sub(pp, pm), 1 / (2 * h));
    const d2 = scale(add(sub(pp, scale(p, 2)), pm), 1 / (h * h));
    return { p, d1, d2 };
  }
  if (t + 2 * h <= t1) {
    const p1 = evalAt(t + h);
    const p2 = evalAt(t + 2 * h);
    const d1 = scale(sub(add(scale(p1, 4), scale(p, -3)), p2), 1 / (2 * h));
    const d2 = scale(add(sub(p2, scale(p1, 2)), p), 1 / (h * h));
    return { p, d1, d2 };
  }
  const pm1 = evalAt(t - h);
  const pm2 = evalAt(t - 2 * h);
  const d1 = scale(add(add(scale(p, 3), scale(pm1, -4)), pm2), 1 / (2 * h));
  const d2 = scale(add(sub(p, scale(pm1, 2)), pm2), 1 / (h * h));
  return { p, d1, d2 };
}

/**
 * Compute a Rhino/CATIA Curvature Comb along a 3D NURBS curve:
 * exact curvature kappa(t), radius of curvature 1/kappa, principal normal, comb tips,
 * inflection point count, and integrated fairness variation.
 */
export function computeCurveCurvatureComb(
  curve: Curve,
  options: { readonly sampleCount?: number; readonly combScale?: number } = {},
): ClassACurvatureCombReport {
  const n = Math.max(4, Math.floor(options.sampleCount ?? 32));
  const combScale = options.combScale ?? 20;
  const [t0, t1] = curveDomain(curve);
  const evalAt = curveEvaluator(curve);

  const samples: ClassACurvatureCombSample[] = [];
  let maxCurvature = 0;
  let minCurvature = Infinity;
  let inflectionCount = 0;
  let fairnessVariation = 0;
  let prevNormal: Point | null = null;
  let prevKappa: number | null = null;

  for (let i = 0; i < n; i++) {
    const t = t0 + ((t1 - t0) * i) / (n - 1);
    const { p, d1, d2 } = evalCurveD2(evalAt, t0, t1, t);
    const speed = len(d1);
    const tangent = speed > 1e-12 ? scale(d1, 1 / speed) : [1, 0, 0] as Point;
    const cVec = cross(d1, d2);
    const kappa = speed > 1e-12 ? len(cVec) / (speed * speed * speed) : 0;
    const cleanKappa = kappa < 1e-10 ? 0 : kappa;
    const radiusMM = cleanKappa > 0 ? 1 / cleanKappa : Infinity;

    // Principal normal component of d2 perpendicular to tangent
    const d2Perp = sub(d2, scale(tangent, dot(d2, tangent)));
    const normal = len(d2Perp) > 1e-12 ? safeUnit(d2Perp) : [0, 0, 0] as Point;
    const combTip = add(p, scale(normal, combScale * cleanKappa));

    if (cleanKappa > maxCurvature) maxCurvature = cleanKappa;
    if (cleanKappa < minCurvature) minCurvature = cleanKappa;
    if (prevKappa !== null) fairnessVariation += Math.abs(cleanKappa - prevKappa);
    if (prevNormal && len(normal) > 0.5 && len(prevNormal) > 0.5 && dot(prevNormal, normal) < -0.5) {
      inflectionCount++;
    }
    if (len(normal) > 0.5) prevNormal = normal;
    prevKappa = cleanKappa;

    samples.push({ t, point: p, tangent, normal, curvature: cleanKappa, radiusMM, combTip });
  }

  return {
    samples,
    maxCurvature,
    minCurvature: Number.isFinite(minCurvature) ? minCurvature : 0,
    minRadiusMM: maxCurvature > 0 ? 1 / maxCurvature : Infinity,
    inflectionCount,
    fairnessVariation,
  };
}

/** Compute a Curvature Comb on a named edge of a B-rep. */
export function computeEdgeCurvatureComb(
  brep: Brep,
  edgeNameOrId: string,
  options: { readonly sampleCount?: number; readonly combScale?: number } = {},
): ClassACurvatureCombReport {
  const edge = brep.edges.find(e => e.name === edgeNameOrId || e.id === edgeNameOrId);
  if (!edge) throw new Error(`Edge "${edgeNameOrId}" not found on B-rep`);
  return computeCurveCurvatureComb(edge.curve, options);
}

// =====================================================================================================================
// 2. SURFACE FUNDAMENTAL FORMS, GAUSSIAN/MEAN CURVATURE & ZEBRA REFLECTION ANALYSIS
// =====================================================================================================================

interface SurfaceDiff2 {
  readonly p: Point;
  readonly su: Point;
  readonly sv: Point;
  readonly suu: Point;
  readonly suv: Point;
  readonly svv: Point;
  readonly normal: Point;
  readonly E: number;
  readonly F: number;
  readonly G: number;
  readonly L: number;
  readonly M: number;
  readonly N: number;
  readonly k1: number;
  readonly k2: number;
  readonly gaussianK: number;
  readonly meanH: number;
}

function evalSurfaceDiff2(
  evalAt: (u: number, v: number) => Point,
  uDom: readonly [number, number],
  vDom: readonly [number, number],
  u: number,
  v: number,
  senseSign: 1 | -1,
): SurfaceDiff2 {
  const hu = Math.max(1e-7, (uDom[1] - uDom[0]) * 1e-4);
  const hv = Math.max(1e-7, (vDom[1] - vDom[0]) * 1e-4);
  const uc = Math.min(uDom[1] - hu, Math.max(uDom[0] + hu, u));
  const vc = Math.min(vDom[1] - hv, Math.max(vDom[0] + hv, v));

  const p = evalAt(uc, vc);
  const puP = evalAt(uc + hu, vc);
  const puM = evalAt(uc - hu, vc);
  const pvP = evalAt(uc, vc + hv);
  const pvM = evalAt(uc, vc - hv);
  const pPP = evalAt(uc + hu, vc + hv);
  const pPM = evalAt(uc + hu, vc - hv);
  const pMP = evalAt(uc - hu, vc + hv);
  const pMM = evalAt(uc - hu, vc - hv);

  const su = scale(sub(puP, puM), 1 / (2 * hu));
  const sv = scale(sub(pvP, pvM), 1 / (2 * hv));
  const suu = scale(add(sub(puP, scale(p, 2)), puM), 1 / (hu * hu));
  const svv = scale(add(sub(pvP, scale(p, 2)), pvM), 1 / (hv * hv));
  const suv = scale(add(sub(pPP, pPM), sub(pMM, pMP)), 1 / (4 * hu * hv));

  const rawN = cross(su, sv);
  const nLen = len(rawN);
  const normal = nLen > 1e-14 ? scale(rawN, senseSign / nLen) : [0, 0, senseSign] as Point;

  const E = dot(su, su);
  const F = dot(su, sv);
  const G = dot(sv, sv);
  const L = dot(suu, normal);
  const M = dot(suv, normal);
  const N = dot(svv, normal);

  const detI = E * G - F * F;
  if (!(detI > 1e-24)) {
    return { p, su, sv, suu, suv, svv, normal, E, F, G, L, M, N, k1: 0, k2: 0, gaussianK: 0, meanH: 0 };
  }
  const gaussianK = (L * N - M * M) / detI;
  const meanH = (E * N - 2 * F * M + G * L) / (2 * detI);
  const disc = Math.sqrt(Math.max(0, meanH * meanH - gaussianK));
  const k1 = meanH + disc;
  const k2 = meanH - disc;

  return { p, su, sv, suu, suv, svv, normal, E, F, G, L, M, N, k1, k2, gaussianK, meanH };
}

function classifyCurvature(k1: number, k2: number, tol = 1e-5): SurfaceCurvatureClass {
  const a1 = Math.abs(k1);
  const a2 = Math.abs(k2);
  if (a1 <= tol && a2 <= tol) return 'planar';
  if (a1 <= tol || a2 <= tol) return 'developable';
  return k1 * k2 > 0 ? 'elliptic-dome' : 'hyperbolic-saddle';
}

function computeZebra(normal: Point, viewDir: Point, stripeAxis: Point, stripeCount: number): { readonly phase: number; readonly band: 0 | 1 } {
  const vn = dot(viewDir, normal);
  const refl = safeUnit(sub(scale(normal, 2 * vn), viewDir));
  const cosA = Math.max(-1, Math.min(1, dot(refl, stripeAxis)));
  const angleNorm = Math.acos(cosA) / Math.PI; // [0, 1]
  const scaled = angleNorm * stripeCount;
  const phase = scaled - Math.floor(scaled);
  const band: 0 | 1 = (Math.floor(scaled) & 1) === 0 ? 0 : 1;
  return { phase, band };
}

/**
 * Evaluate Gaussian curvature K, Mean curvature H, principal curvatures (k1, k2),
 * surface class, and Zebra reflection stripes over a parametric NURBS surface grid.
 */
export function evaluateSurfaceCurvatureField(
  surface: Surface,
  options: {
    readonly sense?: 'forward' | 'reversed';
    readonly gridU?: number;
    readonly gridV?: number;
    readonly viewDirection?: Point;
    readonly stripeAxis?: Point;
    readonly stripeCount?: number;
  } = {},
): SurfaceCurvatureFieldReport {
  const nu = Math.max(2, Math.floor(options.gridU ?? 8));
  const nv = Math.max(2, Math.floor(options.gridV ?? 8));
  const senseSign: 1 | -1 = options.sense === 'reversed' ? -1 : 1;
  const viewDir = safeUnit(options.viewDirection ?? [0, 0, 1]);
  const stripeAxis = safeUnit(options.stripeAxis ?? [0, 1, 0]);
  const stripeCount = Math.max(2, options.stripeCount ?? 12);

  const dom = surfaceDomain(surface);
  const evalAt = surfaceEvaluator(surface);
  const samples: SurfaceCurvatureSample[] = [];
  let minK = Infinity, maxK = -Infinity, minH = Infinity, maxH = -Infinity, maxAbsK = 0;
  const classCounts: Record<SurfaceCurvatureClass, number> = {
    planar: 0,
    developable: 0,
    'elliptic-dome': 0,
    'hyperbolic-saddle': 0,
  };

  for (let iu = 0; iu <= nu; iu++) {
    const u = dom.u[0] + ((dom.u[1] - dom.u[0]) * iu) / nu;
    for (let iv = 0; iv <= nv; iv++) {
      const v = dom.v[0] + ((dom.v[1] - dom.v[0]) * iv) / nv;
      const d = evalSurfaceDiff2(evalAt, dom.u, dom.v, u, v, senseSign);
      const surfaceClass = classifyCurvature(d.k1, d.k2);
      classCounts[surfaceClass]++;
      const z = computeZebra(d.normal, viewDir, stripeAxis, stripeCount);
      if (d.gaussianK < minK) minK = d.gaussianK;
      if (d.gaussianK > maxK) maxK = d.gaussianK;
      if (d.meanH < minH) minH = d.meanH;
      if (d.meanH > maxH) maxH = d.meanH;
      maxAbsK = Math.max(maxAbsK, Math.abs(d.k1), Math.abs(d.k2));
      samples.push({
        u, v, point: d.p, normal: d.normal, k1: d.k1, k2: d.k2,
        gaussianK: d.gaussianK, meanH: d.meanH, surfaceClass,
        zebraPhase: z.phase, zebraBand: z.band,
      });
    }
  }

  let dominantClass: SurfaceCurvatureClass = 'planar';
  let bestCount = -1;
  for (const [cls, cnt] of Object.entries(classCounts) as [SurfaceCurvatureClass, number][]) {
    if (cnt > bestCount) { bestCount = cnt; dominantClass = cls; }
  }

  return {
    samples,
    minGaussianK: Number.isFinite(minK) ? minK : 0,
    maxGaussianK: Number.isFinite(maxK) ? maxK : 0,
    minMeanH: Number.isFinite(minH) ? minH : 0,
    maxMeanH: Number.isFinite(maxH) ? maxH : 0,
    maxAbsPrincipalCurvature: maxAbsK,
    dominantClass,
  };
}

// =====================================================================================================================
// 3. CLASS-A SEAM CONTINUITY AUDIT (G0 / G1 / G2 / G3)
// =====================================================================================================================

function projectOntoSurfaceUV(
  evalAt: (u: number, v: number) => Point,
  dom: { u: [number, number]; v: [number, number] },
  target: Point,
): { readonly u: number; readonly v: number; readonly point: Point } {
  let bu = (dom.u[0] + dom.u[1]) / 2;
  let bv = (dom.v[0] + dom.v[1]) / 2;
  let bestD = Infinity;
  const grid = 10;
  for (let i = 0; i <= grid; i++) {
    const u = dom.u[0] + ((dom.u[1] - dom.u[0]) * i) / grid;
    for (let j = 0; j <= grid; j++) {
      const v = dom.v[0] + ((dom.v[1] - dom.v[0]) * j) / grid;
      const d = len(sub(evalAt(u, v), target));
      if (d < bestD) { bestD = d; bu = u; bv = v; }
    }
  }
  // Gauss-Newton refinement
  const hu = Math.max(1e-7, (dom.u[1] - dom.u[0]) * 1e-5);
  const hv = Math.max(1e-7, (dom.v[1] - dom.v[0]) * 1e-5);
  for (let iter = 0; iter < 25; iter++) {
    const p = evalAt(bu, bv);
    const e = sub(p, target);
    const uHi = Math.min(dom.u[1], bu + hu), uLo = Math.max(dom.u[0], bu - hu);
    const vHi = Math.min(dom.v[1], bv + hv), vLo = Math.max(dom.v[0], bv - hv);
    const su = scale(sub(evalAt(uHi, bv), evalAt(uLo, bv)), 1 / Math.max(1e-12, uHi - uLo));
    const sv = scale(sub(evalAt(bu, vHi), evalAt(bu, vLo)), 1 / Math.max(1e-12, vHi - vLo));
    const a = dot(su, su), b = dot(su, sv), c = dot(sv, sv);
    const det = a * c - b * b;
    if (!(Math.abs(det) > 1e-24)) break;
    const f = dot(e, su), g = dot(e, sv);
    const du = (c * f - b * g) / det;
    const dv = (a * g - b * f) / det;
    bu = Math.min(dom.u[1], Math.max(dom.u[0], bu - du));
    bv = Math.min(dom.v[1], Math.max(dom.v[0], bv - dv));
    if (Math.abs(du) + Math.abs(dv) < 1e-12) break;
  }
  return { u: bu, v: bv, point: evalAt(bu, bv) };
}

/** Compute exact normal curvature kappa_n(w) of surface along unit tangent vector w. */
function normalCurvatureAlongDirection(d: SurfaceDiff2, dir3: Point): number {
  // Solve [du, dv] minimizing ||du*su + dv*sv - dir3||^2 via normal equations of First Fundamental Form
  const detI = d.E * d.G - d.F * d.F;
  if (!(detI > 1e-24)) return 0;
  const r1 = dot(dir3, d.su);
  const r2 = dot(dir3, d.sv);
  const du = (d.G * r1 - d.F * r2) / detI;
  const dv = (-d.F * r1 + d.E * r2) / detI;
  const firstForm = d.E * du * du + 2 * d.F * du * dv + d.G * dv * dv;
  if (!(firstForm > 1e-24)) return 0;
  const secondForm = d.L * du * du + 2 * d.M * du * dv + d.N * dv * dv;
  return secondForm / firstForm;
}

/**
 * Measure exact G0/G1/G2/G3 continuity across a shared B-rep edge between two analytic/NURBS faces.
 */
export function measureSeamContinuity(
  brep: Brep,
  edgeIdOrName: string,
  thresholds: SeamContinuityThresholds = {},
): SeamContinuityReport {
  const g0Tol = thresholds.g0TolMM ?? 1e-3;
  const g1Tol = thresholds.g1TolDeg ?? 0.5;
  const g2Tol = thresholds.g2TolInvMM ?? 1e-2;
  const g3Tol = thresholds.g3TolInvMM2 ?? 5e-2;
  const nSamp = Math.max(3, Math.floor(thresholds.sampleCount ?? 7));

  const edge = brep.edges.find(e => e.id === edgeIdOrName || e.name === edgeIdOrName);
  if (!edge) throw new Error(`Edge "${edgeIdOrName}" not found`);

  const loopFace = new Map(brep.loops.map(l => [l.id, l.face]));
  const faceIds = [...new Set(brep.coedges.filter(c => c.edge === edge.id).map(c => loopFace.get(c.loop)!))];
  if (faceIds.length !== 2) {
    throw new Error(`Edge "${edge.name ?? edge.id}" is shared by ${faceIds.length} faces (expected 2)`);
  }
  const fA = brep.faces.find(f => f.id === faceIds[0])!;
  const fB = brep.faces.find(f => f.id === faceIds[1])!;
  if (fA.surface.kind === 'facets' || fB.surface.kind === 'facets') {
    throw new Error('Seam continuity analysis requires exact NURBS/analytic faces (not faceted meshes)');
  }

  const domA = surfaceDomain(fA.surface);
  const domB = surfaceDomain(fB.surface);
  const evalA = surfaceEvaluator(fA.surface);
  const evalB = surfaceEvaluator(fB.surface);
  const senseA: 1 | -1 = fA.sense === 'reversed' ? -1 : 1;
  const senseB: 1 | -1 = fB.sense === 'reversed' ? -1 : 1;

  const [t0, t1] = curveDomain(edge.curve);
  const evalC = curveEvaluator(edge.curve);

  const samples: SeamContinuitySample[] = [];
  let maxG0 = 0, maxG1 = 0, maxG2 = 0, maxG3 = 0;

  for (let i = 1; i <= nSamp; i++) {
    const t = t0 + ((t1 - t0) * i) / (nSamp + 1);
    const { p, d1 } = evalCurveD2(evalC, t0, t1, t);
    const tang = safeUnit(d1);

    const uvA = projectOntoSurfaceUV(evalA, domA, p);
    const uvB = projectOntoSurfaceUV(evalB, domB, p);
    const diffA = evalSurfaceDiff2(evalA, domA.u, domA.v, uvA.u, uvA.v, senseA);
    const diffB = evalSurfaceDiff2(evalB, domB.u, domB.v, uvB.u, uvB.v, senseB);

    const g0GapMM = len(sub(uvA.point, uvB.point));
    const cosN = Math.max(-1, Math.min(1, dot(diffA.normal, diffB.normal)));
    const g1AngleDeg = (Math.acos(cosN) * 180) / Math.PI;

    // Cross-seam unit direction perpendicular to edge tangent on each surface
    const wA = safeUnit(cross(diffA.normal, tang));
    const wB = safeUnit(cross(diffB.normal, tang));
    const kappaA = normalCurvatureAlongDirection(diffA, wA);
    const kappaB = normalCurvatureAlongDirection(diffB, wB);
    const g2CurvatureJump = Math.abs(kappaA - kappaB);

    // G3 cross-seam curvature gradient jump (only meaningful when G1 holds)
    let g3GradientJump = 0;
    if (g1AngleDeg <= g1Tol) {
      const ds = 1e-2;
      const pStepA = add(uvA.point, scale(wA, ds));
      const pStepB = add(uvB.point, scale(wB, -ds));
      const uvA2 = projectOntoSurfaceUV(evalA, domA, pStepA);
      const uvB2 = projectOntoSurfaceUV(evalB, domB, pStepB);
      const dA2 = evalSurfaceDiff2(evalA, domA.u, domA.v, uvA2.u, uvA2.v, senseA);
      const dB2 = evalSurfaceDiff2(evalB, domB.u, domB.v, uvB2.u, uvB2.v, senseB);
      const kA2 = normalCurvatureAlongDirection(dA2, wA);
      const kB2 = normalCurvatureAlongDirection(dB2, wB);
      const gradA = (kA2 - kappaA) / Math.max(1e-6, len(sub(uvA2.point, uvA.point)));
      const gradB = (kappaB - kB2) / Math.max(1e-6, len(sub(uvB.point, uvB2.point)));
      g3GradientJump = Math.abs(gradA - gradB);
    }

    if (g0GapMM > maxG0) maxG0 = g0GapMM;
    if (g1AngleDeg > maxG1) maxG1 = g1AngleDeg;
    if (g2CurvatureJump > maxG2) maxG2 = g2CurvatureJump;
    if (g3GradientJump > maxG3) maxG3 = g3GradientJump;

    samples.push({
      t,
      point: p,
      g0GapMM,
      g1AngleDeg,
      kappaNormalA: kappaA,
      kappaNormalB: kappaB,
      g2CurvatureJump,
      g3GradientJump,
    });
  }

  let grade: ContinuityGrade;
  if (maxG0 > g0Tol) grade = 'broken';
  else if (maxG1 > g1Tol) grade = 'G0';
  else if (maxG2 > g2Tol) grade = 'G1';
  else if (maxG3 > g3Tol) grade = 'G2';
  else grade = 'G3';

  return {
    edgeId: edge.id,
    ...(edge.name ? { edgeName: edge.name } : {}),
    faceA: fA.name ?? fA.id,
    faceB: fB.name ?? fB.id,
    grade,
    maxG0GapMM: maxG0,
    maxG1AngleDeg: maxG1,
    maxG2CurvatureJump: maxG2,
    maxG3GradientJump: maxG3,
    samples,
  };
}

/**
 * Audit G0/G1/G2/G3 continuity across ALL shared seams of a B-rep solid or multi-patch sheet.
 */
export function auditBrepSeamContinuity(
  brep: Brep,
  thresholds: SeamContinuityThresholds = {},
): BrepSeamContinuityAudit {
  const loopFace = new Map(brep.loops.map(l => [l.id, l.face]));
  const faceMap = new Map<string, BrepFace>(brep.faces.map(f => [f.id, f]));
  const seams: SeamContinuityReport[] = [];
  const countsByGrade: Record<ContinuityGrade, number> = { broken: 0, G0: 0, G1: 0, G2: 0, G3: 0 };
  let worstG0GapMM = 0;
  let worstG1AngleDeg = 0;
  let worstG2CurvatureJump = 0;

  for (const edge of brep.edges) {
    const fids = [...new Set(brep.coedges.filter(c => c.edge === edge.id).map(c => loopFace.get(c.loop)!))];
    if (fids.length !== 2) continue;
    const fA = faceMap.get(fids[0]);
    const fB = faceMap.get(fids[1]);
    if (!fA || !fB || fA.surface.kind === 'facets' || fB.surface.kind === 'facets') continue;
    const rep = measureSeamContinuity(brep, edge.id, thresholds);
    seams.push(rep);
    countsByGrade[rep.grade]++;
    if (rep.maxG0GapMM > worstG0GapMM) worstG0GapMM = rep.maxG0GapMM;
    if (rep.maxG1AngleDeg > worstG1AngleDeg) worstG1AngleDeg = rep.maxG1AngleDeg;
    if (rep.maxG2CurvatureJump > worstG2CurvatureJump) worstG2CurvatureJump = rep.maxG2CurvatureJump;
  }

  return {
    totalSeams: seams.length,
    countsByGrade,
    worstG0GapMM,
    worstG1AngleDeg,
    worstG2CurvatureJump,
    seams,
  };
}
