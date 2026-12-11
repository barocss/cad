// Surface Loft (layer 3 feature):
// Skinning / lofting through 2+ open or closed 3D curve sections (including mixed topologies such as
// rectangle-to-circle duct transitions) into a strict zero-thickness open (or closed-loop) sheet B-rep
// via Piegl & Tiller global NURBS surface skinning (ruled linear or smooth cubic across sections).
import { KernelError } from '../core/barocss-error.js';
import { curveDomain, evaluateCurve, validateCurve, validateSurface } from '../core/math.js';
import { add, len, scale, sub } from '../core/vec3.js';
import { geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import { buildBrep, checkBrep, type Brep, type BrepFaceInput } from '../brep/brep-core.js';
import {
  normalizeBrepEdgeNames,
  type BrepBodyInput, type BrepEdgeInput, type BrepVertexInput,
} from '../brep/freeform-surface-utils.js';
import type { Curve, Point, Surface } from '../types.js';

export interface LoftSurfaceSheetOptions {
  readonly id?: string;
  /** 2 or more ordered sections; each section is a connected open chain or closed loop of 3D curves. */
  readonly sections: readonly (readonly Curve[])[];
  /** Optional 1..N guide rail 3D curves (e.g. 3–4 guide rails) for smooth Gordon-blended single-wall skinning (#27846). */
  readonly guides?: readonly Curve[];
  /** Smooth cubic B-spline interpolation across sections (true) or ruled linear transitions (false). */
  readonly smooth?: boolean;
  /** Connect the last section smoothly back to the first section (requires >= 3 sections). */
  readonly closed?: boolean;
  /** Skip cyclic seam re-alignment between sections (used by sweep where stations already carry exact RMF/twist phase). */
  readonly preserveAlignment?: boolean;
  readonly tolerance?: number;
}

export interface LoftSurfaceSheetReport {
  readonly sectionCount: number;
  readonly faceCount: number;
  readonly edgeCount: number;
  readonly closedSections: boolean;
  readonly closedLoft: boolean;
  readonly smooth: boolean;
}

export interface LoftSurfaceSheetResult {
  readonly brep: Brep;
  readonly report: LoftSurfaceSheetReport;
}

export class SurfaceLoftError extends KernelError {
  constructor(readonly refusal: 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'GEOMETRY', detail: string) {
    super(`surface loft: ${detail}`, { code: refusal });
    this.name = 'SurfaceLoftError';
  }
}

// ---- Arc-length polyline sampler for a connected curve chain --------------------------------------------

interface ChainSampler {
  readonly closed: boolean;
  readonly totalLength: number;
  evalAt(sNorm: number): Point;
}

function buildChainSampler(curves: readonly Curve[], tol: number): ChainSampler {
  if (!curves.length) throw new SurfaceLoftError('INPUT', 'section has no curves');
  const samplesPerCurve = 32;
  const pts: Point[] = [];
  const cumLen: number[] = [0];
  let total = 0;

  for (let ci = 0; ci < curves.length; ci++) {
    const c = curves[ci];
    const [t0, t1] = curveDomain(c);
    const startIdx = ci === 0 ? 0 : 1;
    if (ci > 0) {
      const prevEnd = pts[pts.length - 1];
      const nextStart = evaluateCurve(c, t0);
      if (len(sub(prevEnd, nextStart)) > Math.max(tol * 20, 1e-3)) {
        throw new SurfaceLoftError('GEOMETRY', `section curves are disconnected between segment ${ci - 1} and ${ci}`);
      }
    }
    for (let k = startIdx; k <= samplesPerCurve; k++) {
      const u = t0 + ((t1 - t0) * k) / samplesPerCurve;
      const p = evaluateCurve(c, u);
      if (pts.length > 0) {
        total += len(sub(p, pts[pts.length - 1]));
        cumLen.push(total);
      }
      pts.push(p);
    }
  }
  if (!(total > tol * 10)) {
    throw new SurfaceLoftError('GEOMETRY', 'section has zero arc length');
  }
  const closed = len(sub(pts[0], pts[pts.length - 1])) <= Math.max(tol * 20, 1e-3);

  const evalAt = (sNorm: number): Point => {
    const clamped = closed
      ? ((sNorm % 1) + 1) % 1
      : Math.max(0, Math.min(1, sNorm));
    const target = clamped * total;
    let lo = 0, hi = cumLen.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (cumLen[mid] <= target) lo = mid;
      else hi = mid;
    }
    const segLen = cumLen[hi] - cumLen[lo];
    const f = segLen > 1e-12 ? (target - cumLen[lo]) / segLen : 0;
    return add(scale(pts[lo], 1 - f), scale(pts[hi], f));
  };

  return { closed, totalLength: total, evalAt };
}

// ---- Piegl & Tiller global clamped B-spline interpolation -----------------------------------------------

function averagedKnots(params: readonly number[], degree: number): number[] {
  const n = params.length;
  const p = Math.min(degree, n - 1);
  const knots: number[] = [];
  for (let i = 0; i <= p; i++) knots.push(0);
  for (let j = 1; j <= n - p - 1; j++) {
    let sum = 0;
    for (let i = j; i < j + p; i++) sum += params[i];
    knots.push(sum / p);
  }
  for (let i = 0; i <= p; i++) knots.push(1);
  return knots;
}

function evalBasisRow(u: number, degree: number, knots: readonly number[], n: number): number[] {
  const N = new Array<number>(n).fill(0);
  if (u <= knots[0]) { N[0] = 1; return N; }
  if (u >= knots[knots.length - 1]) { N[n - 1] = 1; return N; }
  let span = degree;
  for (let i = degree; i < n; i++) {
    if (u >= knots[i] && u < knots[i + 1]) { span = i; break; }
  }
  const left = new Array<number>(degree + 1).fill(0);
  const right = new Array<number>(degree + 1).fill(0);
  const b = new Array<number>(degree + 1).fill(0);
  b[0] = 1;
  for (let j = 1; j <= degree; j++) {
    left[j] = u - knots[span + 1 - j];
    right[j] = knots[span + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const denom = right[r + 1] + left[j - r];
      const temp = denom > 1e-15 ? b[r] / denom : 0;
      b[r] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    b[j] = saved;
  }
  for (let j = 0; j <= degree; j++) {
    N[span - degree + j] = b[j];
  }
  return N;
}

function solveLinear3D(A: number[][], rhs: readonly Point[]): Point[] {
  const n = rhs.length;
  const M = A.map((row, i) => [...row, rhs[i][0], rhs[i][1], rhs[i][2]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    let best = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > best) { best = v; piv = r; }
    }
    if (best < 1e-14) {
      throw new SurfaceLoftError('GEOMETRY', 'singular interpolation matrix across loft sections (duplicate or collinear sections)');
    }
    if (piv !== col) {
      const tmp = M[col]; M[col] = M[piv]; M[piv] = tmp;
    }
    const diag = M[col][col];
    for (let c = col; c < n + 3; c++) M[col][c] /= diag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col];
      if (Math.abs(f) < 1e-16) continue;
      for (let c = col; c < n + 3; c++) M[r][c] -= f * M[col][c];
    }
  }
  return M.map(row => [row[n], row[n + 1], row[n + 2]] as Point);
}

function fitSplinePoles(pts: readonly Point[], params: readonly number[], degree: number): { degree: number; knots: number[]; poles: Point[] } {
  const n = pts.length;
  const p = Math.min(degree, n - 1);
  if (p <= 1) {
    return { degree: 1, knots: [0, ...params, 1], poles: pts.map(q => [q[0], q[1], q[2]] as Point) };
  }
  const knots = averagedKnots(params, p);
  const A = params.map(u => evalBasisRow(u, p, knots, n));
  const poles = solveLinear3D(A, pts);
  // Preserve bit-exact endpoints
  poles[0] = [pts[0][0], pts[0][1], pts[0][2]];
  poles[n - 1] = [pts[n - 1][0], pts[n - 1][1], pts[n - 1][2]];
  return { degree: p, knots, poles };
}

function isoCurveFromGrid(
  id: string,
  degree: number,
  knots: readonly number[],
  poles: readonly Point[],
): Curve {
  const c: Curve = {
    kind: 'curve',
    id,
    degree,
    knots: [...knots],
    controlPoints: poles.map(p => [p[0], p[1], p[2]] as Point),
    weights: poles.map(() => 1),
  };
  validateCurve(c);
  return c;
}

// ---- Section alignment (zero-twist orientation & seam phase matching) -----------------------------------

function alignSectionSamples(
  samplers: readonly ChainSampler[],
  closed: boolean,
  sampleCount: number,
  preserveAlignment = false,
): Point[][] {
  const result: Point[][] = [];
  const sampleOne = (s: ChainSampler, shift: number, reverse: boolean): Point[] => {
    const out: Point[] = [];
    for (let i = 0; i < sampleCount; i++) {
      const f = i / (sampleCount - 1);
      const t = closed ? (reverse ? shift - f : shift + f) : (reverse ? 1 - f : f);
      out.push(s.evalAt(t));
    }
    return out;
  };

  result.push(sampleOne(samplers[0], 0, false));
  for (let k = 1; k < samplers.length; k++) {
    if (preserveAlignment) {
      result.push(sampleOne(samplers[k], 0, false));
      continue;
    }
    const prev = result[k - 1];
    let bestPts: Point[] = [];
    let bestCost = Infinity;
    const shifts = closed ? 64 : 1;
    for (const rev of [false, true]) {
      for (let si = 0; si < shifts; si++) {
        const cand = sampleOne(samplers[k], si / shifts, rev);
        let cost = 0;
        for (let i = 0; i < sampleCount; i++) {
          const d = sub(cand[i], prev[i]);
          cost += d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
        }
        if (cost < bestCost) {
          bestCost = cost;
          bestPts = cand;
        }
      }
    }
    result.push(bestPts);
  }
  return result;
}

/**
 * Lofts through 2+ open or closed 3D section chains into a strict zero-thickness sheet B-rep.
 */
export function loftSurfaceSheet(options: LoftSurfaceSheetOptions): LoftSurfaceSheetResult {
  const id = options.id ?? 'surface_loft';
  if (options.sections.length < 2) {
    throw new SurfaceLoftError('INPUT', 'surface loft requires at least 2 sections');
  }
  const closedLoft = options.closed === true;
  if (closedLoft && options.sections.length < 3) {
    throw new SurfaceLoftError('PARAMETER', 'closed surface loft requires at least 3 sections');
  }
  const smooth = options.smooth === true;

  const allPts = options.sections.flatMap(sec => sec.flatMap(c => c.controlPoints));
  const tol = options.tolerance ?? linearToleranceMM(geometryScaleMM(allPts));

  const samplers = options.sections.map(sec => buildChainSampler(sec, tol));
  const closedSections = samplers[0].closed;
  if (samplers.some(s => s.closed !== closedSections)) {
    throw new SurfaceLoftError('INPUT', 'all surface loft sections must be either open or closed (cannot mix open and closed sections)');
  }

  // Partition closed profiles into 4 U-quarters (exact 4 sides for rectangles, 4 90° arcs for circles)
  // so sharp corners stay crisp and there is never a periodic U self-seam.
  const uStripCount = closedSections ? 4 : 1;
  const ptsPerStrip = closedSections ? 7 : 13;
  const totalUSamples = uStripCount * (ptsPerStrip - 1) + 1;
  const alignedSections = alignSectionSamples(samplers, closedSections, totalUSamples, options.preserveAlignment === true);

  // Optional multi-rail Gordon guide blending (supports 1..N guide curves, including 3–4+ guide rails, #27846).
  let effectiveSections = alignedSections;
  let effectiveSmooth = smooth;
  if (options.guides && options.guides.length > 0) {
    if (closedLoft) {
      throw new SurfaceLoftError('PARAMETER', 'guide rails are not supported on closed-loop surface lofts');
    }
    const guides = options.guides;
    for (const g of guides) {
      try { validateCurve(g); } catch (e) { throw new SurfaceLoftError('INPUT', `invalid guide curve: ${(e as Error).message}`); }
    }
    const K = guides.length;
    const sec0 = alignedSections[0];
    const railIndices: number[] = [];
    const railU: number[] = [];
    for (let r = 0; r < K; r++) {
      const [gt0] = curveDomain(guides[r]);
      const pStart = evaluateCurve(guides[r], gt0);
      let bestI = 0, bestD = Infinity;
      const limitI = closedSections ? totalUSamples - 1 : totalUSamples;
      for (let i = 0; i < limitI; i++) {
        const d = len(sub(sec0[i], pStart));
        if (d < bestD) { bestD = d; bestI = i; }
      }
      railIndices.push(bestI);
      railU.push(bestI / (totalUSamples - 1));
    }
    // Positive-definite cardinal kernel (periodic on closed sections, Gaussian on open sections).
    const alpha = Math.max(2.0, 0.5 * K);
    const kernel = (du: number): number => {
      if (closedSections) {
        const s = Math.sin(Math.PI * du);
        return Math.exp(-alpha * s * s);
      }
      return Math.exp(-alpha * du * du);
    };
    const solveScalar = (A: number[][], b: number[]): number[] => {
      const n = b.length;
      const M = A.map((row, i) => [...row, b[i]]);
      for (let col = 0; col < n; col++) {
        let piv = col, best = Math.abs(M[col][col]);
        for (let row = col + 1; row < n; row++) if (Math.abs(M[row][col]) > best) { best = Math.abs(M[row][col]); piv = row; }
        if (best < 1e-14) throw new SurfaceLoftError('GEOMETRY', 'coincident guide rail stations on surface loft section 0');
        if (piv !== col) { const tmp = M[col]; M[col] = M[piv]; M[piv] = tmp; }
        const diag = M[col][col];
        for (let c = col; c <= n; c++) M[col][c] /= diag;
        for (let row = 0; row < n; row++) {
          if (row === col) continue;
          const f = M[row][col];
          for (let c = col; c <= n; c++) M[row][c] -= f * M[col][c];
        }
      }
      return M.map(row => row[n]);
    };
    const gram = Array.from({ length: K }, (_, r) => Array.from({ length: K }, (_, s) => kernel(railU[r] - railU[s])));
    const invCols = Array.from({ length: K }, (_, col) => {
      const e = new Array<number>(K).fill(0);
      e[col] = 1;
      return solveScalar(gram, e);
    });
    const weightsAtU = (u: number): number[] => {
      const kv = railU.map(ur => kernel(u - ur));
      const w = new Array<number>(K).fill(0);
      for (let r = 0; r < K; r++) {
        let sum = 0;
        for (let s = 0; s < K; s++) sum += invCols[s][r] * kv[s];
        w[r] = sum;
      }
      return w;
    };

    // Build baseline chord-length V curve for each U sample, then add smooth Gordon rail residuals.
    const nOrig = alignedSections.length;
    const baseV: number[] = [0];
    let totV = 0;
    for (let k = 1; k < nOrig; k++) {
      let avg = 0;
      for (let i = 0; i < totalUSamples; i++) avg += len(sub(alignedSections[k][i], alignedSections[k - 1][i]));
      totV += avg / totalUSamples;
      baseV.push(totV);
    }
    const baseNormV = baseV.map(x => (totV > 1e-12 ? x / totV : 0));
    const baseCols: Curve[] = Array.from({ length: totalUSamples }, (_, i) => {
      const colPts = alignedSections.map(row => row[i]);
      const fitted = fitSplinePoles(colPts, baseNormV, smooth ? 3 : 1);
      return { kind: 'curve', id: `bc_${i}`, degree: fitted.degree, knots: fitted.knots, controlPoints: fitted.poles, weights: fitted.poles.map(() => 1) };
    });

    const guideSamplers = guides.map(g => buildChainSampler([g], tol));
    const nBlendedV = Math.max(9, 4 * nOrig + 1);
    const uWeightRows = Array.from({ length: totalUSamples }, (_, i) => weightsAtU(i / (totalUSamples - 1)));
    const blended: Point[][] = [];
    for (let j = 0; j < nBlendedV; j++) {
      const v = j / (nBlendedV - 1);
      const deltas: Point[] = [];
      for (let r = 0; r < K; r++) {
        const pGuide = guideSamplers[r].evalAt(v);
        const pBase = evaluateCurve(baseCols[railIndices[r]], v);
        deltas.push(sub(pGuide, pBase));
      }
      const row: Point[] = [];
      for (let i = 0; i < totalUSamples; i++) {
        const pBase = evaluateCurve(baseCols[i], v);
        const w = uWeightRows[i];
        let dx = 0, dy = 0, dz = 0;
        for (let r = 0; r < K; r++) {
          dx += w[r] * deltas[r][0];
          dy += w[r] * deltas[r][1];
          dz += w[r] * deltas[r][2];
        }
        row.push([pBase[0] + dx, pBase[1] + dy, pBase[2] + dz]);
      }
      if (closedSections) row[totalUSamples - 1] = [row[0][0], row[0][1], row[0][2]];
      blended.push(row);
    }
    effectiveSections = blended;
    effectiveSmooth = true;
  }

  // Build V-sectors: 1 sector for open loft, 2 sectors for closed periodic loft (avoiding V self-seam)
  const vSections: Point[][][] = [];
  if (closedLoft) {
    const wrapped = [...effectiveSections, effectiveSections[0]];
    const split = Math.floor(effectiveSections.length / 2);
    vSections.push(wrapped.slice(0, split + 1));
    vSections.push(wrapped.slice(split));
  } else {
    vSections.push(effectiveSections);
  }

  const vSectorCount = vSections.length;
  const uStationCount = closedSections ? uStripCount : uStripCount + 1;
  const vStationCount = closedLoft ? vSectorCount : vSectorCount + 1;

  // Compute chord-length V parameter vectors for each V-sector
  const sectorData = vSections.map(secList => {
    const nV = secList.length;
    const paramsV: number[] = [0];
    let totalV = 0;
    for (let k = 1; k < nV; k++) {
      let avgDist = 0;
      for (let u = 0; u < totalUSamples; u++) {
        avgDist += len(sub(secList[k][u], secList[k - 1][u]));
      }
      avgDist /= totalUSamples;
      if (!(avgDist > tol * 5)) {
        throw new SurfaceLoftError('GEOMETRY', `loft sections ${k - 1} and ${k} are coincident`);
      }
      totalV += avgDist;
      paramsV.push(totalV);
    }
    const normV = paramsV.map(v => v / totalV);
    const degV = effectiveSmooth ? Math.min(3, nV - 1) : 1;
    return { secList, normV, degV };
  });

  // For each (vSector, uStrip), fit the exact tensor-product B-spline surface S(u, v)
  const paramsU = Array.from({ length: ptsPerStrip }, (_, i) => i / (ptsPerStrip - 1));
  const degU = Math.min(3, ptsPerStrip - 1);

  interface PatchGrid {
    surface: Surface;
    uCurveStart: Curve; // v = 0
    uCurveEnd: Curve;   // v = 1
    vCurveStart: Curve; // u = 0
    vCurveEnd: Curve;   // u = 1
  }

  const patches: PatchGrid[][] = [];
  for (let vs = 0; vs < vSectorCount; vs++) {
    const { secList, normV, degV } = sectorData[vs];
    const rowPatches: PatchGrid[] = [];
    for (let us = 0; us < uStripCount; us++) {
      const uOffset = us * (ptsPerStrip - 1);
      // Step 1: Fit U-curves for every section in this V-sector
      let knotsU: number[] = [];
      let actualDegU = degU;
      const uPolesBySec: Point[][] = [];
      for (let k = 0; k < secList.length; k++) {
        const stripPts = secList[k].slice(uOffset, uOffset + ptsPerStrip);
        const fitted = fitSplinePoles(stripPts, paramsU, degU);
        knotsU = fitted.knots;
        actualDegU = fitted.degree;
        uPolesBySec.push(fitted.poles);
      }

      // Step 2: Interpolate across V for every U-pole index
      let knotsV: number[] = [];
      let actualDegV = degV;
      const controlPoints: Point[][] = [];
      for (let ui = 0; ui < ptsPerStrip; ui++) {
        const colPts = uPolesBySec.map(row => row[ui]);
        const fittedV = fitSplinePoles(colPts, normV, degV);
        knotsV = fittedV.knots;
        actualDegV = fittedV.degree;
        controlPoints.push(fittedV.poles);
      }
      const weights = controlPoints.map(row => row.map(() => 1));
      const fId = `${id}_f${vs}_${us}`;
      const surface: Surface = {
        kind: 'surface',
        id: fId,
        degreeU: actualDegU,
        degreeV: actualDegV,
        knotsU,
        knotsV,
        controlPoints,
        weights,
      };
      validateSurface(surface);

      const nV = controlPoints[0].length;
      const uStartPoles = controlPoints.map(row => row[0]);
      const uEndPoles = controlPoints.map(row => row[nV - 1]);
      const vStartPoles = controlPoints[0];
      const vEndPoles = controlPoints[ptsPerStrip - 1];

      rowPatches.push({
        surface,
        uCurveStart: isoCurveFromGrid(`${id}_eu_${vs}_${us}_0`, actualDegU, knotsU, uStartPoles),
        uCurveEnd: isoCurveFromGrid(`${id}_eu_${vs}_${us}_1`, actualDegU, knotsU, uEndPoles),
        vCurveStart: isoCurveFromGrid(`${id}_ev_${vs}_${us}_0`, actualDegV, knotsV, vStartPoles),
        vCurveEnd: isoCurveFromGrid(`${id}_ev_${vs}_${us}_1`, actualDegV, knotsV, vEndPoles),
      });
    }
    patches.push(rowPatches);
  }

  // Assemble exact shared vertices, edges, and faces into a strict sheet B-rep
  const vertices: BrepVertexInput[] = [];
  const vertId = (vk: number, uk: number) => `${id}_v${vk}_${uk}`;
  for (let vk = 0; vk < vStationCount; vk++) {
    const secPts = vk < vSectorCount ? vSections[vk][0] : vSections[vSectorCount - 1][vSections[vSectorCount - 1].length - 1];
    for (let uk = 0; uk < uStationCount; uk++) {
      const pt = secPts[uk * (ptsPerStrip - 1)];
      vertices.push({ id: vertId(vk, uk), point: [pt[0], pt[1], pt[2]], tolerance: tol });
    }
  }

  const edges: BrepEdgeInput[] = [];
  const uEdgeId = (vk: number, us: number) => `${id}_eu${vk}_${us}`;
  const vEdgeId = (vs: number, uk: number) => `${id}_ev${vs}_${uk}`;
  const nextU = (us: number) => (closedSections ? (us + 1) % uStripCount : us + 1);
  const nextV = (vs: number) => (closedLoft ? (vs + 1) % vSectorCount : vs + 1);

  // U-edges (section boundaries at each V station)
  for (let vk = 0; vk < vStationCount; vk++) {
    for (let us = 0; us < uStripCount; us++) {
      const eId = uEdgeId(vk, us);
      const curve = vk < vSectorCount
        ? { ...patches[vk][us].uCurveStart, id: eId }
        : { ...patches[vSectorCount - 1][us].uCurveEnd, id: eId };
      edges.push({ id: eId, curve, vertices: [vertId(vk, us), vertId(vk, nextU(us))], tolerance: tol });
    }
  }

  // V-edges (longitudinal rail boundaries at each U station)
  for (let vs = 0; vs < vSectorCount; vs++) {
    const vNext = nextV(vs);
    for (let uk = 0; uk < uStationCount; uk++) {
      const eId = vEdgeId(vs, uk);
      const curve = uk < uStripCount
        ? { ...patches[vs][uk].vCurveStart, id: eId }
        : { ...patches[vs][uStripCount - 1].vCurveEnd, id: eId };
      edges.push({ id: eId, curve, vertices: [vertId(vs, uk), vertId(vNext, uk)], tolerance: tol });
    }
  }

  // Faces
  const faces: BrepFaceInput[] = [];
  for (let vs = 0; vs < vSectorCount; vs++) {
    const vNext = nextV(vs);
    for (let us = 0; us < uStripCount; us++) {
      const uNext = nextU(us);
      faces.push({
        id: `${id}_f${vs}_${us}`,
        name: `${id}.face${vs}_${us}`,
        surface: patches[vs][us].surface,
        sense: 'forward',
        loops: [{
          kind: 'outer',
          uses: [
            { edge: uEdgeId(vs, us), sense: 'forward' },
            { edge: vEdgeId(vs, uNext), sense: 'forward' },
            { edge: uEdgeId(vNext, us), sense: 'reversed' },
            { edge: vEdgeId(vs, us), sense: 'reversed' },
          ],
        }],
      });
    }
  }

  const isClosedSheet = closedSections && closedLoft;
  const body: BrepBodyInput = {
    id: `${id}_sheet`,
    kind: 'sheet',
    shells: [{ id: `${id}_shell`, closed: isClosedSheet, faces }],
  };

  const brep = buildBrep({
    source: { family: 'surface-loft', id },
    vertices,
    edges,
    bodies: [body],
    tolerance: tol,
  });
  normalizeBrepEdgeNames(brep);

  const chk = checkBrep(brep, { strict: true });
  if (!chk.valid) {
    throw new SurfaceLoftError('GEOMETRY', `lofted surface failed strict B-rep check: ${chk.issues[0] ?? 'invalid B-rep'}`);
  }

  return {
    brep,
    report: {
      sectionCount: options.sections.length,
      faceCount: brep.faces.length,
      edgeCount: brep.edges.length,
      closedSections,
      closedLoft,
      smooth,
    },
  };
}
