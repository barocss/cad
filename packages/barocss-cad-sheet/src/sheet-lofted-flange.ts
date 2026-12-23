// Sheet Metal Lofted Flange (#2707):
// Builds a constant-thickness sheet-metal transition solid bridging two separated closed planar
// sketches (e.g. square-to-round HVAC duct, rectangle-to-circle hopper, tapered shroud) in either
// press-brake `bent` (faceted) or smooth `formed` mode, with optional `seamGap` slit for rolling/braking.
import { KernelError } from '@barocss/cad/plugin';
import { curveDomain, evaluateCurve, validateSurface } from '@barocss/cad/plugin';
import { add, cross, dot, len, scale, sub, unit } from '@barocss/cad/plugin';
import { geometryScaleMM, linearToleranceMM } from '@barocss/cad/plugin';
import {
  buildBrep, checkBrep, lineCurve,
  type Brep, type BrepFaceInput,
} from '@barocss/cad/plugin';
import {
  normalizeBrepEdgeNames,
  type BrepBodyInput, type BrepEdgeInput, type BrepVertexInput,
} from '@barocss/cad/plugin';
import type { Curve, Point, Surface } from '@barocss/cad/plugin';
import type { BendTable, SheetReport } from './sheet-metal.js';

export type LoftedFlangeForming = 'bent' | 'formed';
export type LoftedFlangeSide = 'outside' | 'inside' | 'midplane';

export interface SheetLoftedFlangeOptions {
  readonly id?: string;
  readonly curvesA: readonly Curve[];
  readonly curvesB: readonly Curve[];
  readonly thickness: number;
  readonly bendRadius: number;
  readonly kFactor?: number;
  readonly bendTable?: BendTable;
  readonly forming?: LoftedFlangeForming;
  readonly facetsPerQuarter?: number;
  readonly side?: LoftedFlangeSide;
  readonly seamGap?: number;
  readonly tolerance?: number;
}

export interface SheetLoftedFlangeReport {
  readonly faceCount: number;
  readonly panelCount: number;
  readonly forming: LoftedFlangeForming;
  readonly thickness: number;
  readonly bendRadius: number;
  readonly seamGap: number;
}

export interface SheetLoftedFlangeResult {
  readonly brep: Brep;
  readonly sheet: SheetReport;
  readonly report: SheetLoftedFlangeReport;
}

export class SheetLoftedFlangeError extends KernelError {
  constructor(readonly refusal: 'INPUT' | 'PARAMETER' | 'GEOMETRY', detail: string) {
    super(`sheet lofted flange: ${detail}`, { code: refusal });
    this.name = 'SheetLoftedFlangeError';
  }
}

const LINEAR_KNOTS: readonly number[] = [0, 0, 1, 1];
const LINEAR_WEIGHTS: readonly (readonly number[])[] = [[1, 1], [1, 1]];
const REV_CHOICES: readonly boolean[] = [false, true];

interface ClosedLoopSampler {
  readonly totalLength: number;
  readonly centroid: Point;
  evalAt(sNorm: number): Point;
}

function buildClosedLoopSampler(curves: readonly Curve[], label: string, tol: number): ClosedLoopSampler {
  if (!curves.length) throw new SheetLoftedFlangeError('INPUT', `${label} has no curves`);
  const samplesPerCurve = 32;
  const pts: Point[] = [];
  const cumLen: number[] = [0];
  let total = 0;

  for (let ci = 0; ci < curves.length; ci++) {
    const c = curves[ci];
    const [t0, t1] = curveDomain(c);
    const startIdx = ci === 0 ? 0 : 1;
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
  if (!(total > tol * 10)) throw new SheetLoftedFlangeError('GEOMETRY', `${label} has zero perimeter`);
  if (len(sub(pts[0], pts[pts.length - 1])) > Math.max(tol * 50, 1e-2)) {
    throw new SheetLoftedFlangeError('INPUT', `${label} must be a closed profile loop`);
  }

  let cx = 0, cy = 0, cz = 0;
  const nUnique = pts.length - 1;
  for (let i = 0; i < nUnique; i++) {
    cx += pts[i][0];
    cy += pts[i][1];
    cz += pts[i][2];
  }
  const centroid: Point = [cx / nUnique, cy / nUnique, cz / nUnique];

  const evalAt = (sNorm: number): Point => {
    const wrapped = ((sNorm % 1) + 1) % 1;
    const target = wrapped * total;
    let lo = 0;
    let hi = cumLen.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (cumLen[mid] <= target) lo = mid;
      else hi = mid;
    }
    const segLen = cumLen[hi] - cumLen[lo];
    const frac = segLen > 1e-12 ? (target - cumLen[lo]) / segLen : 0;
    return add(scale(pts[lo], 1 - frac), scale(pts[hi], frac));
  };

  return { totalLength: total, centroid, evalAt };
}

function bilinearQuadSurface(id: string, p00: Point, p10: Point, p11: Point, p01: Point): Surface {
  // u along p00->p10, v along p00->p01 -> normal = (p10-p00) x (p01-p00) matches loop (p00->p10->p11->p01)
  const surface: Surface = {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [...LINEAR_KNOTS],
    knotsV: [...LINEAR_KNOTS],
    controlPoints: [
      [[p00[0], p00[1], p00[2]], [p01[0], p01[1], p01[2]]],
      [[p10[0], p10[1], p10[2]], [p11[0], p11[1], p11[2]]],
    ],
    weights: LINEAR_WEIGHTS.map(r => [...r]),
  };
  validateSurface(surface);
  return surface;
}

/**
 * Builds a constant-thickness sheet-metal lofted flange solid between two separated closed profiles.
 */
export function buildSheetLoftedFlange(options: SheetLoftedFlangeOptions): SheetLoftedFlangeResult {
  if (!options || typeof options !== 'object' || !Array.isArray(options.curvesA) || !Array.isArray(options.curvesB)) {
    throw new SheetLoftedFlangeError('INPUT', 'options.curvesA and options.curvesB must be arrays of curves');
  }
  if (
    options.curvesA.some(c => !c || typeof c !== 'object' || !Array.isArray(c.controlPoints))
    || options.curvesB.some(c => !c || typeof c !== 'object' || !Array.isArray(c.controlPoints))
  ) {
    throw new SheetLoftedFlangeError('INPUT', 'curvesA and curvesB must contain valid curves');
  }
  const id = options.id ?? 'sheet_lofted_flange';
  const T = options.thickness;
  const R = options.bendRadius;
  if (!Number.isFinite(T) || T <= 0) throw new SheetLoftedFlangeError('PARAMETER', 'thickness must be positive');
  if (!Number.isFinite(R) || R < 0) throw new SheetLoftedFlangeError('PARAMETER', 'bendRadius must be >= 0');

  const forming: LoftedFlangeForming = options.forming ?? 'bent';
  if (forming !== 'bent' && forming !== 'formed') {
    throw new SheetLoftedFlangeError('PARAMETER', 'forming must be bent or formed');
  }
  const side: LoftedFlangeSide = options.side ?? 'outside';
  if (side !== 'outside' && side !== 'inside' && side !== 'midplane') {
    throw new SheetLoftedFlangeError('PARAMETER', 'side must be outside, inside, or midplane');
  }
  const seamGap = options.seamGap ?? 0;
  if (!Number.isFinite(seamGap) || seamGap < 0) {
    throw new SheetLoftedFlangeError('PARAMETER', 'seamGap must be >= 0');
  }

  const defaultFpQ = forming === 'formed' ? 6 : 3;
  const facetsPerQuarter = Math.round(options.facetsPerQuarter ?? defaultFpQ);
  if (!Number.isFinite(facetsPerQuarter) || facetsPerQuarter < 1 || facetsPerQuarter > 12) {
    throw new SheetLoftedFlangeError('PARAMETER', 'facetsPerQuarter must be between 1 and 12');
  }

  const allPts = [
    ...options.curvesA.flatMap(c => c.controlPoints),
    ...options.curvesB.flatMap(c => c.controlPoints),
  ];
  const tol = options.tolerance ?? linearToleranceMM(geometryScaleMM(allPts));

  const samplerA = buildClosedLoopSampler(options.curvesA, 'profile A', tol);
  const samplerB = buildClosedLoopSampler(options.curvesB, 'profile B', tol);

  const axisVec = sub(samplerB.centroid, samplerA.centroid);
  const loftHeight = len(axisVec);
  if (!(loftHeight > Math.max(T * 0.5, 0.2))) {
    throw new SheetLoftedFlangeError('GEOMETRY', 'profiles must lie on separated planes');
  }
  const dirAB = unit(axisVec);

  const panelCount = facetsPerQuarter * 4;

  // Enforce CCW winding of profile A around dirAB so (tangent x dirAB) always points outward.
  const rawA: Point[] = [];
  for (let i = 0; i < panelCount; i++) rawA.push(samplerA.evalAt(i / panelCount));
  let signedAreaA = 0;
  for (let i = 0; i < panelCount; i++) {
    const r0 = sub(rawA[i], samplerA.centroid);
    const r1 = sub(rawA[(i + 1) % panelCount], samplerA.centroid);
    signedAreaA += dot(cross(r0, r1), dirAB);
  }
  const revA = signedAreaA < 0;

  const evalA = (f: number): Point => samplerA.evalAt(revA ? 1 - f : f);

  // Align profile B to profile A minimizing squared chord sum (zero-twist seam alignment).
  let bestShift = 0;
  let bestRevB = false;
  let bestCost = Infinity;
  const shifts = 64;
  const refA: Point[] = Array.from({ length: panelCount }, (_, i) => evalA(i / panelCount));
  for (const revB of REV_CHOICES) {
    for (let si = 0; si < shifts; si++) {
      const shift = si / shifts;
      let cost = 0;
      for (let i = 0; i < panelCount; i++) {
        const f = i / panelCount;
        const pB = samplerB.evalAt(revB ? shift - f : shift + f);
        const d = sub(pB, refA[i]);
        cost += d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
      }
      if (cost < bestCost) {
        bestCost = cost;
        bestShift = shift;
        bestRevB = revB;
      }
    }
  }
  const evalB = (f: number): Point => samplerB.evalAt(bestRevB ? bestShift - f : bestShift + f);

  const openSeam = seamGap > 1e-4;
  if (openSeam) {
    const minPerim = Math.min(samplerA.totalLength, samplerB.totalLength);
    if (seamGap >= minPerim * 0.25) {
      throw new SheetLoftedFlangeError('PARAMETER', 'seamGap is too wide for the profile perimeter');
    }
  }

  const trimA = openSeam ? (seamGap * 0.5) / samplerA.totalLength : 0;
  const trimB = openSeam ? (seamGap * 0.5) / samplerB.totalLength : 0;

  const stationCount = openSeam ? panelCount + 1 : panelCount;
  const ptsA: Point[] = [];
  const ptsB: Point[] = [];
  for (let i = 0; i < stationCount; i++) {
    const u = i / panelCount;
    const fA = openSeam ? trimA + u * (1 - 2 * trimA) : u;
    const fB = openSeam ? trimB + u * (1 - 2 * trimB) : u;
    ptsA.push(evalA(fA));
    ptsB.push(evalB(fB));
  }

  // Compute smooth outward wall normal at each station (pointing outward away from centroid).
  const outOffset = side === 'outside' ? T : side === 'midplane' ? T * 0.5 : 0;
  const inOffset = side === 'inside' ? -T : side === 'midplane' ? -T * 0.5 : 0;

  const outerA: Point[] = [];
  const innerA: Point[] = [];
  const outerB: Point[] = [];
  const innerB: Point[] = [];
  const dirOutAList: Point[] = [];
  const dirOutBList: Point[] = [];
  const cosAList: number[] = [];
  const cosBList: number[] = [];

  for (let i = 0; i < stationCount; i++) {
    const prevIdx = openSeam ? Math.max(0, i - 1) : (i - 1 + panelCount) % panelCount;
    const nextIdx = openSeam ? Math.min(stationCount - 1, i + 1) : (i + 1) % panelCount;

    const tanA = sub(ptsA[nextIdx], ptsA[prevIdx]);
    const tanB = sub(ptsB[nextIdx], ptsB[prevIdx]);
    const ruling = sub(ptsB[i], ptsA[i]);

    let nA = cross(tanA, ruling);
    if (len(nA) <= 1e-9) nA = sub(ptsA[i], samplerA.centroid);
    nA = unit(nA);
    if (dot(nA, sub(ptsA[i], samplerA.centroid)) < 0) nA = scale(nA, -1);

    let nB = cross(tanB, ruling);
    if (len(nB) <= 1e-9) nB = sub(ptsB[i], samplerB.centroid);
    nB = unit(nB);
    if (dot(nB, sub(ptsB[i], samplerB.centroid)) < 0) nB = scale(nB, -1);

    // Project outward normals onto the respective profile planes so end rims remain crisp and flat!
    const nAPlane = sub(nA, scale(dirAB, dot(nA, dirAB)));
    const nBPlane = sub(nB, scale(dirAB, dot(nB, dirAB)));
    const dirOutA = len(nAPlane) > 1e-6 ? unit(nAPlane) : nA;
    const dirOutB = len(nBPlane) > 1e-6 ? unit(nBPlane) : nB;

    // Compensate wall thickness by cos(slopeAngle) so true perpendicular sheet thickness is exact T
    const cosA = Math.max(0.35, Math.abs(dot(dirOutA, nA)));
    const cosB = Math.max(0.35, Math.abs(dot(dirOutB, nB)));
    dirOutAList.push(dirOutA);
    dirOutBList.push(dirOutB);
    cosAList.push(cosA);
    cosBList.push(cosB);
  }

  // On an open seam, align both seam endpoints along their shared bisector normal so the slit
  // stays parallel and never self-intersects through sharp corners when side='inside' (#4321).
  if (openSeam && stationCount >= 2) {
    const last = stationCount - 1;
    const bisA = add(dirOutAList[0], dirOutAList[last]);
    if (len(bisA) > 1e-6) {
      const seamDirA = unit(bisA);
      dirOutAList[0] = seamDirA;
      dirOutAList[last] = seamDirA;
      const avgCosA = Math.max(0.35, 0.5 * (cosAList[0] + cosAList[last]));
      cosAList[0] = avgCosA;
      cosAList[last] = avgCosA;
    }
    const bisB = add(dirOutBList[0], dirOutBList[last]);
    if (len(bisB) > 1e-6) {
      const seamDirB = unit(bisB);
      dirOutBList[0] = seamDirB;
      dirOutBList[last] = seamDirB;
      const avgCosB = Math.max(0.35, 0.5 * (cosBList[0] + cosBList[last]));
      cosBList[0] = avgCosB;
      cosBList[last] = avgCosB;
    }
  }

  for (let i = 0; i < stationCount; i++) {
    outerA.push(add(ptsA[i], scale(dirOutAList[i], outOffset / cosAList[i])));
    innerA.push(add(ptsA[i], scale(dirOutAList[i], inOffset / cosAList[i])));
    outerB.push(add(ptsB[i], scale(dirOutBList[i], outOffset / cosBList[i])));
    innerB.push(add(ptsB[i], scale(dirOutBList[i], inOffset / cosBList[i])));
  }

  // Assemble vertices, edges, and manifold closed solid faces.
  const vertices: BrepVertexInput[] = [];
  const vOA = (i: number) => `${id}_voa_${i}`;
  const vIA = (i: number) => `${id}_via_${i}`;
  const vOB = (i: number) => `${id}_vob_${i}`;
  const vIB = (i: number) => `${id}_vib_${i}`;

  for (let i = 0; i < stationCount; i++) {
    vertices.push({ id: vOA(i), point: outerA[i], tolerance: tol });
    vertices.push({ id: vIA(i), point: innerA[i], tolerance: tol });
    vertices.push({ id: vOB(i), point: outerB[i], tolerance: tol });
    vertices.push({ id: vIB(i), point: innerB[i], tolerance: tol });
  }

  const edges: BrepEdgeInput[] = [];
  const eOA = (i: number) => `${id}_eoa_${i}`;
  const eIA = (i: number) => `${id}_eia_${i}`;
  const eOB = (i: number) => `${id}_eob_${i}`;
  const eIB = (i: number) => `${id}_eib_${i}`;
  const eVO = (i: number) => `${id}_evo_${i}`;
  const eVI = (i: number) => `${id}_evi_${i}`;
  const eRA = (i: number) => `${id}_era_${i}`;
  const eRB = (i: number) => `${id}_erb_${i}`;

  const nextStation = (i: number) => (openSeam ? i + 1 : (i + 1) % panelCount);

  for (let i = 0; i < panelCount; i++) {
    const j = nextStation(i);
    edges.push({ id: eOA(i), curve: lineCurve(eOA(i), outerA[i], outerA[j]), vertices: [vOA(i), vOA(j)], tolerance: tol });
    edges.push({ id: eIA(i), curve: lineCurve(eIA(i), innerA[i], innerA[j]), vertices: [vIA(i), vIA(j)], tolerance: tol });
    edges.push({ id: eOB(i), curve: lineCurve(eOB(i), outerB[i], outerB[j]), vertices: [vOB(i), vOB(j)], tolerance: tol });
    edges.push({ id: eIB(i), curve: lineCurve(eIB(i), innerB[i], innerB[j]), vertices: [vIB(i), vIB(j)], tolerance: tol });
  }
  for (let i = 0; i < stationCount; i++) {
    edges.push({ id: eVO(i), curve: lineCurve(eVO(i), outerA[i], outerB[i]), vertices: [vOA(i), vOB(i)], tolerance: tol });
    edges.push({ id: eVI(i), curve: lineCurve(eVI(i), innerA[i], innerB[i]), vertices: [vIA(i), vIB(i)], tolerance: tol });
    edges.push({ id: eRA(i), curve: lineCurve(eRA(i), innerA[i], outerA[i]), vertices: [vIA(i), vOA(i)], tolerance: tol });
    edges.push({ id: eRB(i), curve: lineCurve(eRB(i), outerB[i], innerB[i]), vertices: [vOB(i), vIB(i)], tolerance: tol });
  }

  const faces: BrepFaceInput[] = [];
  for (let i = 0; i < panelCount; i++) {
    const j = nextStation(i);
    // Outer wall: (outerA[i] -> outerA[j] -> outerB[j] -> outerB[i])
    faces.push({
      id: `${id}_fo_${i}`,
      name: `${id}.outer${i}`,
      surface: bilinearQuadSurface(`${id}_so_${i}`, outerA[i], outerA[j], outerB[j], outerB[i]),
      sense: 'forward',
      loops: [{
        kind: 'outer',
        uses: [
          { edge: eOA(i), sense: 'forward' },
          { edge: eVO(j), sense: 'forward' },
          { edge: eOB(i), sense: 'reversed' },
          { edge: eVO(i), sense: 'reversed' },
        ],
      }],
    });
    // Inner wall: (innerA[i] -> innerB[i] -> innerB[j] -> innerA[j])
    faces.push({
      id: `${id}_fi_${i}`,
      name: `${id}.inner${i}`,
      surface: bilinearQuadSurface(`${id}_si_${i}`, innerA[i], innerB[i], innerB[j], innerA[j]),
      sense: 'forward',
      loops: [{
        kind: 'outer',
        uses: [
          { edge: eVI(i), sense: 'forward' },
          { edge: eIB(i), sense: 'forward' },
          { edge: eVI(j), sense: 'reversed' },
          { edge: eIA(i), sense: 'reversed' },
        ],
      }],
    });
    // Bottom rim (A): (innerA[i] -> innerA[j] -> outerA[j] -> outerA[i])
    faces.push({
      id: `${id}_fba_${i}`,
      name: `${id}.rimA${i}`,
      surface: bilinearQuadSurface(`${id}_sba_${i}`, innerA[i], innerA[j], outerA[j], outerA[i]),
      sense: 'forward',
      loops: [{
        kind: 'outer',
        uses: [
          { edge: eIA(i), sense: 'forward' },
          { edge: eRA(j), sense: 'forward' },
          { edge: eOA(i), sense: 'reversed' },
          { edge: eRA(i), sense: 'reversed' },
        ],
      }],
    });
    // Top rim (B): (outerB[i] -> outerB[j] -> innerB[j] -> innerB[i])
    faces.push({
      id: `${id}_fbb_${i}`,
      name: `${id}.rimB${i}`,
      surface: bilinearQuadSurface(`${id}_sbb_${i}`, outerB[i], outerB[j], innerB[j], innerB[i]),
      sense: 'forward',
      loops: [{
        kind: 'outer',
        uses: [
          { edge: eOB(i), sense: 'forward' },
          { edge: eRB(j), sense: 'forward' },
          { edge: eIB(i), sense: 'reversed' },
          { edge: eRB(i), sense: 'reversed' },
        ],
      }],
    });
  }

  if (openSeam) {
    const last = stationCount - 1;
    // Seam start cap (i = 0): (innerA[0] -> outerA[0] -> outerB[0] -> innerB[0])
    faces.push({
      id: `${id}_fseam0`,
      name: `${id}.seamStart`,
      surface: bilinearQuadSurface(`${id}_sseam0`, innerA[0], outerA[0], outerB[0], innerB[0]),
      sense: 'forward',
      loops: [{
        kind: 'outer',
        uses: [
          { edge: eRA(0), sense: 'forward' },
          { edge: eVO(0), sense: 'forward' },
          { edge: eRB(0), sense: 'forward' },
          { edge: eVI(0), sense: 'reversed' },
        ],
      }],
    });
    // Seam end cap (i = last): (outerA[last] -> innerA[last] -> innerB[last] -> outerB[last])
    faces.push({
      id: `${id}_fseam1`,
      name: `${id}.seamEnd`,
      surface: bilinearQuadSurface(`${id}_sseam1`, outerA[last], innerA[last], innerB[last], outerB[last]),
      sense: 'forward',
      loops: [{
        kind: 'outer',
        uses: [
          { edge: eRA(last), sense: 'reversed' },
          { edge: eVI(last), sense: 'forward' },
          { edge: eRB(last), sense: 'reversed' },
          { edge: eVO(last), sense: 'reversed' },
        ],
      }],
    });
  }

  const body: BrepBodyInput = {
    id: `${id}_solid`,
    kind: 'solid',
    shells: [{ id: `${id}_shell`, closed: true, faces }],
  };

  const brep = buildBrep({
    source: { family: 'sheet-lofted-flange', id },
    vertices,
    edges,
    bodies: [body],
    tolerance: tol,
  });
  normalizeBrepEdgeNames(brep);

  const chk = checkBrep(brep, { strict: true });
  if (!chk.valid) {
    throw new SheetLoftedFlangeError(
      'GEOMETRY',
      `sheet lofted flange produced invalid B-rep (${chk.issues.slice(0, 3).join('; ')})`,
    );
  }

  const sheet: SheetReport = {
    thickness: T,
    bendRadius: R,
    ...(options.bendTable ? { bendTable: options.bendTable } : { kFactor: options.kFactor ?? 0.5 }),
    fixedFace: `${id}.outer0`,
    bends: [],
  };

  return {
    brep,
    sheet,
    report: {
      faceCount: brep.faces.length,
      panelCount,
      forming,
      thickness: T,
      bendRadius: R,
      seamGap,
    },
  };
}
