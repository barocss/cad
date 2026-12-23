// General IGES 5.3 ASCII importer supporting external CAD files (#3220):
// - Curves: 110 (Line), 100 (Circular Arc), 102 (Composite Curve), 126 (Rational B-Spline Curve)
// - Transforms: 124 (Transformation Matrix, arbitrarily chained with cycle protection)
// - Surfaces: 128 (Rational B-Spline Surface), 108 (Bounded Plane), 118 (Ruled Surface),
//   120 (Surface of Revolution), 122 (Tabulated Cylinder), 190 (Plane Surface), 192 (Right Circular Cylinder)
// - Trimmed faces: 142 (Curve on Parametric Surface) + 144 (Trimmed Parametric Surface, outer + hole UV/3D loops)
// - Topology / Solids: 502 (Vertex List), 504 (Edge List), 508 (Loop), 510 (Face), 514 (Shell),
//   186 (Manifold Solid B-Rep Object — MSBO)
// Unsupported entities are explicitly counted and reported in `skippedEntities` and `warnings` (never silently lost).
import { isFrom, kernelRefusal, type KernelDiagnostic, type KernelError } from '../core/barocss-error.js';
import { buildBrep, checkBrep, lineCurve, loopVectorArea, surfaceNormalAtCentre, type Brep, type BrepFaceInput, type BrepLoopInput } from '../brep/brep-core.js';
import { brepQuadratureIntegrals } from '../brep/brep-mass-quadrature.js';
import { tessellateBrep } from '../brep/brep-tessellate.js';
import { polyhedralIntegrals } from '../brep/solid-mass.js';
import { splitCurveAtParameterExact } from './step-nurbs-split.js';
import { curveDomain, evaluateCurve, evaluateSurface, surfaceDomain, validateCurve, validateSurface } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import type { Curve, Point, Surface } from '../types.js';

export const IGES_GENERAL_IMPORTER_VERSION = 'barocss-general-iges-importer-v1';

export type IGESGeneralErrorCode =
  | 'EMPTY_INPUT'
  | 'INVALID_FORMAT'
  | 'BAD_GLOBAL'
  | 'BAD_DIRECTORY'
  | 'BAD_PARAMETER'
  | 'TRANSFORM_CYCLE'
  | 'BUDGET'
  | 'IGES_TRIMMED_SURFACE_UNSUPPORTED';

export const igesGeneralError = (code: IGESGeneralErrorCode, detail: string, diagnostic?: KernelDiagnostic) =>
  kernelRefusal('iges-general-import', code, `IGES general import [${code}]: ${detail}`, undefined, diagnostic) as KernelError & { readonly code: IGESGeneralErrorCode };

export const isIGESGeneralError = (e: unknown): e is KernelError & { readonly code: IGESGeneralErrorCode } =>
  isFrom<IGESGeneralErrorCode>(e, 'iges-general-import');

export type IGESLengthUnit = 'in' | 'mm' | 'ft' | 'mi' | 'm' | 'km' | 'mil' | 'um' | 'cm' | 'uin';

export interface IGESGeneralImportOptions {
  readonly idPrefix?: string;
  readonly maxEntities?: number;
  /** Alias for `maxEntities` limiting total IGES directory entries accepted. */
  readonly entityBudget?: number;
  readonly maxRecords?: number;
  /** Maximum IGES input size in bytes accepted (default: 64 MiB, #30836). */
  readonly maxBytes?: number;
  readonly trimSamplesPerCurve?: number;
}

export interface IGESGeneralWarning {
  readonly code: string;
  readonly entityType?: number;
  readonly dePointer?: number;
  readonly detail: string;
}

export interface IGESTrimLoopUv {
  readonly uv: readonly (readonly [number, number])[];
  readonly keep: 'inside' | 'outside';
}

export interface IGESTrimmedFace {
  readonly id: string;
  readonly label: string;
  readonly dePointer: number;
  readonly surface: Surface;
  readonly outerLoop: IGESTrimLoopUv | null;
  readonly innerLoops: readonly IGESTrimLoopUv[];
  readonly outerCurves3d: readonly Curve[];
  readonly innerCurves3d: readonly (readonly Curve[])[];
}

export interface IGESTopologySolid {
  readonly id: string;
  readonly label: string;
  readonly dePointer: number;
  readonly shellCount: number;
  readonly voidShellCount: number;
  readonly faceCount: number;
  readonly loopCount: number;
  readonly edgeCount: number;
  readonly vertexCount: number;
  readonly eulerCharacteristic: number;
  readonly closedShell: boolean;
  readonly faces: readonly IGESTrimmedFace[];
}

export interface IGESGeneralImportResult {
  readonly contract: typeof IGES_GENERAL_IMPORTER_VERSION;
  readonly format: 'IGES 5.3 ASCII';
  readonly generalIGESConformance: true;
  readonly units: IGESLengthUnit;
  readonly unitFlag: number;
  readonly scaleToMM: number;
  readonly productName: string;
  readonly author: string;
  readonly entityCounts: Readonly<Record<string, number>>;
  readonly curves: readonly Curve[];
  readonly surfaces: readonly Surface[];
  /** Preserved IGES Directory Entry labels (columns 57–64) keyed by imported curve id. */
  readonly curveLabels: Readonly<Record<string, string>>;
  /** Preserved IGES Directory Entry labels (columns 57–64) keyed by imported surface id. */
  readonly surfaceLabels: Readonly<Record<string, string>>;
  readonly trimmedFaces: readonly IGESTrimmedFace[];
  readonly solids: readonly IGESTopologySolid[];
  readonly skippedEntities: Readonly<Record<string, number>>;
  readonly warnings: readonly IGESGeneralWarning[];
}

// ---------------------------------------------------------------------------
// Module-level hoisted constants

const DEFAULT_MAX_ENTITIES = 50_000;
const DEFAULT_MAX_RECORDS = 500_000;
const DEFAULT_TRIM_SAMPLES = 36;
const MAX_TRANSFORM_DEPTH = 32;
const MAX_COMPOSITE_DEPTH = 32;

const UNIT_FLAG_INFO: Readonly<Record<number, { readonly name: IGESLengthUnit; readonly toMM: number }>> = Object.freeze({
  1: { name: 'in', toMM: 25.4 },
  2: { name: 'mm', toMM: 1 },
  4: { name: 'ft', toMM: 304.8 },
  5: { name: 'mi', toMM: 1_609_344 },
  6: { name: 'm', toMM: 1000 },
  7: { name: 'km', toMM: 1_000_000 },
  8: { name: 'mil', toMM: 0.0254 },
  9: { name: 'um', toMM: 0.001 },
  10: { name: 'cm', toMM: 10 },
  11: { name: 'uin', toMM: 0.0000254 },
});

const SUPPORTED_ENTITY_TYPES: ReadonlySet<number> = new Set([
  100, 102, 108, 110, 118, 120, 122, 124, 126, 128,
  142, 144, 186, 190, 192, 502, 504, 508, 510, 514,
]);

type Mat3x4 = readonly [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
];

const IDENTITY_MAT: Mat3x4 = Object.freeze([
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
] as const);

interface DirectoryEntry {
  readonly dePointer: number;
  readonly entityType: number;
  readonly paramPtr: number;
  readonly transformPtr: number;
  readonly subordinate: number;
  readonly paramLineCount: number;
  readonly formNumber: number;
  readonly label: string;
}

// ---------------------------------------------------------------------------
// Low-level IGES 80-column section & parameter tokenization

function parseIntField(field: string | undefined, fallback = 0): number {
  if (field === undefined) return fallback;
  const trimmed = field.trim();
  if (!trimmed) return fallback;
  if (!/^[+-]?\d+$/.test(trimmed)) {
    throw igesGeneralError('BAD_PARAMETER', `Non-integer IGES numeric field "${trimmed}".`);
  }
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(value)) {
    throw igesGeneralError('BAD_PARAMETER', `Non-finite IGES integer field "${trimmed}".`);
  }
  return value;
}

function parseIgesReal(token: string | undefined, fallback = 0): number {
  if (token === undefined) return fallback;
  const trimmed = token.trim();
  if (!trimmed) return fallback;
  const normalized = trimmed.replace(/[dD]/g, 'E');
  const value = Number(normalized);
  if (!Number.isFinite(value)) {
    throw igesGeneralError('BAD_PARAMETER', `Non-finite or non-numeric IGES real parameter "${trimmed}".`);
  }
  return value;
}

function tokenizeIgesRecords(
  rawText: string,
  paramDelim: string,
  recordDelim: string,
): string[] {
  const tokens: string[] = [];
  let i = 0;
  const n = rawText.length;

  while (i < n) {
    while (i < n && (rawText[i] === ' ' || rawText[i] === '\t' || rawText[i] === '\r' || rawText[i] === '\n')) i++;
    if (i >= n) break;
    if (rawText[i] === recordDelim) break;
    if (rawText[i] === paramDelim) {
      tokens.push('');
      i++;
      continue;
    }

    // Check for Hollerith string: <digits>H<payload>
    const hMatch = /^(\d+)H/.exec(rawText.slice(i, i + 16));
    if (hMatch) {
      const charCount = Number.parseInt(hMatch[1], 10);
      const start = i + hMatch[0].length;
      const payload = rawText.slice(start, start + charCount);
      tokens.push(payload);
      i = start + charCount;
      while (i < n && (rawText[i] === ' ' || rawText[i] === '\t')) i++;
      if (i < n && rawText[i] === paramDelim) i++;
      continue;
    }

    let end = i;
    while (end < n && rawText[end] !== paramDelim && rawText[end] !== recordDelim) end++;
    tokens.push(rawText.slice(i, end).trim());
    i = end;
    if (i < n && rawText[i] === paramDelim) i++;
  }

  return tokens;
}

function detectGlobalDelimiters(globalRaw: string): { paramDelim: string; recordDelim: string; startOffset: number } {
  let paramDelim = ',';
  let recordDelim = ';';
  let i = 0;
  while (i < globalRaw.length && globalRaw[i] === ' ') i++;

  // Field 1: parameter delimiter (default ',')
  if (globalRaw[i] === ',') {
    i++;
  } else {
    const m1 = /^(\d+)H/.exec(globalRaw.slice(i, i + 12));
    if (m1) {
      const len1 = Number.parseInt(m1[1], 10);
      const pStart = i + m1[0].length;
      if (len1 >= 1 && pStart + len1 <= globalRaw.length) {
        paramDelim = globalRaw.slice(pStart, pStart + len1);
        i = pStart + len1;
        while (i < globalRaw.length && globalRaw[i] === ' ') i++;
        if (globalRaw[i] === paramDelim) i++;
      }
    }
  }

  while (i < globalRaw.length && globalRaw[i] === ' ') i++;
  // Field 2: record delimiter (default ';')
  if (globalRaw[i] === paramDelim) {
    i++;
  } else {
    const m2 = /^(\d+)H/.exec(globalRaw.slice(i, i + 12));
    if (m2) {
      const len2 = Number.parseInt(m2[1], 10);
      const rStart = i + m2[0].length;
      if (len2 >= 1 && rStart + len2 <= globalRaw.length) {
        recordDelim = globalRaw.slice(rStart, rStart + len2);
        i = rStart + len2;
        while (i < globalRaw.length && globalRaw[i] === ' ') i++;
        if (globalRaw[i] === paramDelim) i++;
      }
    }
  }

  return { paramDelim, recordDelim, startOffset: i };
}

// ---------------------------------------------------------------------------
// 3D Transform helpers

function mulMat3x4(a: Mat3x4, b: Mat3x4): Mat3x4 {
  return [
    a[0] * b[0] + a[1] * b[4] + a[2] * b[8],
    a[0] * b[1] + a[1] * b[5] + a[2] * b[9],
    a[0] * b[2] + a[1] * b[6] + a[2] * b[10],
    a[0] * b[3] + a[1] * b[7] + a[2] * b[11] + a[3],
    a[4] * b[0] + a[5] * b[4] + a[6] * b[8],
    a[4] * b[1] + a[5] * b[5] + a[6] * b[9],
    a[4] * b[2] + a[5] * b[6] + a[6] * b[10],
    a[4] * b[3] + a[5] * b[7] + a[6] * b[11] + a[7],
    a[8] * b[0] + a[9] * b[4] + a[10] * b[8],
    a[8] * b[1] + a[9] * b[5] + a[10] * b[9],
    a[8] * b[2] + a[9] * b[6] + a[10] * b[10],
    a[8] * b[3] + a[9] * b[7] + a[10] * b[11] + a[11],
  ];
}

function applyMat3x4(m: Mat3x4, p: Point): Point {
  return [
    m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
    m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
    m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11],
  ];
}

function applyMat3x4Dir(m: Mat3x4, v: Point): Point {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[4] * v[0] + m[5] * v[1] + m[6] * v[2],
    m[8] * v[0] + m[9] * v[1] + m[10] * v[2],
  ];
}

function rotatePointAboutAxis(p: Point, origin: Point, axisUnit: Point, angleRad: number): Point {
  const v = sub(p, origin);
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const d = dot(axisUnit, v);
  const kxv = cross(axisUnit, v);
  return add(origin, [
    v[0] * c + kxv[0] * s + axisUnit[0] * d * (1 - c),
    v[1] * c + kxv[1] * s + axisUnit[1] * d * (1 - c),
    v[2] * c + kxv[2] * s + axisUnit[2] * d * (1 - c),
  ]);
}

// ---------------------------------------------------------------------------
// NURBS builders

function makeLineCurve(id: string, a: Point, b: Point): Curve {
  const curve: Curve = {
    kind: 'curve',
    id,
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [a, b],
    weights: [1, 1],
  };
  validateCurve(curve);
  return curve;
}

function makeArcCurve(
  id: string,
  center: Point,
  uAxis: Point,
  vAxis: Point,
  radius: number,
  startAngle: number,
  sweep: number,
): Curve {
  const nSpans = Math.max(1, Math.min(8, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9)));
  const dTheta = sweep / nSpans;
  const wMid = Math.cos(dTheta / 2);
  const rMid = radius / wMid;
  const at = (ang: number, r: number): Point =>
    add(center, add(scale(uAxis, r * Math.cos(ang)), scale(vAxis, r * Math.sin(ang))));

  const controlPoints: Point[] = [at(startAngle, radius)];
  const weights: number[] = [1];
  const knots: number[] = [0, 0, 0];

  for (let i = 0; i < nSpans; i++) {
    const a0 = startAngle + dTheta * i;
    const a1 = a0 + dTheta;
    const am = (a0 + a1) / 2;
    controlPoints.push(at(am, rMid), at(a1, radius));
    weights.push(wMid, 1);
    if (i === nSpans - 1) {
      knots.push(i + 1, i + 1, i + 1);
    } else {
      knots.push(i + 1, i + 1);
    }
  }

  const curve: Curve = { kind: 'curve', id, degree: 2, knots, controlPoints, weights };
  validateCurve(curve);
  return curve;
}

function makePlanarPatch(id: string, origin: Point, uVec: Point, vVec: Point, uMin: number, uMax: number, vMin: number, vMax: number): Surface {
  const p = (u: number, v: number): Point => add(origin, add(scale(uVec, u), scale(vVec, v)));
  const surface: Surface = {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [uMin, uMin, uMax, uMax],
    knotsV: [vMin, vMin, vMax, vMax],
    controlPoints: [
      [p(uMin, vMin), p(uMin, vMax)],
      [p(uMax, vMin), p(uMax, vMax)],
    ],
    weights: [
      [1, 1],
      [1, 1],
    ],
  };
  validateSurface(surface);
  return surface;
}

function makeCylinderPatch(
  id: string,
  origin: Point,
  axisUnit: Point,
  refDirUnit: Point,
  radius: number,
  zMin: number,
  zMax: number,
): Surface {
  const uAxis = refDirUnit;
  const vAxis = unit(cross(axisUnit, uAxis));
  const nSpans = 4;
  const dTheta = (Math.PI * 2) / nSpans;
  const wMid = Math.cos(dTheta / 2);
  const rMid = radius / wMid;
  const ringPoint = (ang: number, r: number, z: number): Point =>
    add(add(origin, scale(axisUnit, z)), add(scale(uAxis, r * Math.cos(ang)), scale(vAxis, r * Math.sin(ang))));

  const controlPoints: Point[][] = [];
  const weights: number[][] = [];
  const knotsU: number[] = [0, 0, 0];

  controlPoints.push([ringPoint(0, radius, zMin), ringPoint(0, radius, zMax)]);
  weights.push([1, 1]);

  for (let i = 0; i < nSpans; i++) {
    const a0 = dTheta * i;
    const a1 = a0 + dTheta;
    const am = (a0 + a1) / 2;
    controlPoints.push([ringPoint(am, rMid, zMin), ringPoint(am, rMid, zMax)]);
    weights.push([wMid, wMid]);
    controlPoints.push([ringPoint(a1, radius, zMin), ringPoint(a1, radius, zMax)]);
    weights.push([1, 1]);
    if (i === nSpans - 1) knotsU.push(i + 1, i + 1, i + 1);
    else knotsU.push(i + 1, i + 1);
  }

  const surface: Surface = {
    kind: 'surface',
    id,
    degreeU: 2,
    degreeV: 1,
    knotsU,
    knotsV: [zMin, zMin, zMax, zMax],
    controlPoints,
    weights,
  };
  validateSurface(surface);
  return surface;
}

function makeTabulatedCylinderSurface(id: string, generatrix: Curve, offsetVec: Point): Surface {
  const controlPoints: Point[][] = generatrix.controlPoints.map(pt => [pt, add(pt, offsetVec)]);
  const weights: number[][] = generatrix.weights.map(w => [w, w]);
  const surface: Surface = {
    kind: 'surface',
    id,
    degreeU: generatrix.degree,
    degreeV: 1,
    knotsU: [...generatrix.knots],
    knotsV: [0, 0, 1, 1],
    controlPoints,
    weights,
  };
  validateSurface(surface);
  return surface;
}

function makeRuledSurface(id: string, curveA: Curve, curveB: Curve): Surface {
  // Sample both curves uniformly if their degree/knot structures differ so any pair of curves produces a valid NURBS surface.
  if (
    curveA.degree === curveB.degree &&
    curveA.controlPoints.length === curveB.controlPoints.length &&
    curveA.knots.length === curveB.knots.length &&
    curveA.knots.every((k, idx) => Math.abs(k - curveB.knots[idx]) <= 1e-9)
  ) {
    const surface: Surface = {
      kind: 'surface',
      id,
      degreeU: curveA.degree,
      degreeV: 1,
      knotsU: [...curveA.knots],
      knotsV: [0, 0, 1, 1],
      controlPoints: curveA.controlPoints.map((pt, idx) => [pt, curveB.controlPoints[idx]]),
      weights: curveA.weights.map((w, idx) => [w, curveB.weights[idx]]),
    };
    validateSurface(surface);
    return surface;
  }

  const samples = 16;
  const [a0, a1] = curveDomain(curveA);
  const [b0, b1] = curveDomain(curveB);
  const controlPoints: Point[][] = [];
  const weights: number[][] = [];
  const knotsU: number[] = [0, 0];
  for (let i = 0; i <= samples; i++) {
    const frac = i / samples;
    controlPoints.push([
      evaluateCurve(curveA, a0 + (a1 - a0) * frac),
      evaluateCurve(curveB, b0 + (b1 - b0) * frac),
    ]);
    weights.push([1, 1]);
    if (i > 0 && i < samples) knotsU.push(frac);
  }
  knotsU.push(1, 1);
  const surface: Surface = {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU,
    knotsV: [0, 0, 1, 1],
    controlPoints,
    weights,
  };
  validateSurface(surface);
  return surface;
}

function makeRevolutionSurface(
  id: string,
  generatrix: Curve,
  axisOrigin: Point,
  axisUnit: Point,
  startAngle: number,
  endAngle: number,
): Surface {
  let sweep = endAngle - startAngle;
  if (Math.abs(sweep) < 1e-9) sweep = Math.PI * 2;
  const nSpans = Math.max(1, Math.min(8, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9)));
  const dTheta = sweep / nSpans;
  const wMid = Math.cos(dTheta / 2);

  const knotsV: number[] = [0, 0, 0];
  for (let j = 0; j < nSpans; j++) {
    if (j === nSpans - 1) knotsV.push(j + 1, j + 1, j + 1);
    else knotsV.push(j + 1, j + 1);
  }

  const controlPoints: Point[][] = [];
  const weights: number[][] = [];
  for (let i = 0; i < generatrix.controlPoints.length; i++) {
    const basePt = generatrix.controlPoints[i];
    const baseW = generatrix.weights[i];
    const vFromAxis = sub(basePt, axisOrigin);
    const axial = dot(vFromAxis, axisUnit);
    const axisFoot = add(axisOrigin, scale(axisUnit, axial));
    const radialVec = sub(basePt, axisFoot);
    const radius = len(radialVec);

    const rowPts: Point[] = [];
    const rowW: number[] = [];
    const pStart = rotatePointAboutAxis(basePt, axisOrigin, axisUnit, startAngle);
    rowPts.push(pStart);
    rowW.push(baseW);

    for (let j = 0; j < nSpans; j++) {
      const a0 = startAngle + dTheta * j;
      const a1 = a0 + dTheta;
      const am = (a0 + a1) / 2;
      if (radius > 1e-9) {
        const midRadial = rotatePointAboutAxis(radialVec, [0, 0, 0], axisUnit, am);
        const midPt = add(axisFoot, scale(midRadial, 1 / wMid));
        rowPts.push(midPt);
      } else {
        rowPts.push(axisFoot);
      }
      rowW.push(baseW * wMid);
      rowPts.push(rotatePointAboutAxis(basePt, axisOrigin, axisUnit, a1));
      rowW.push(baseW);
    }

    controlPoints.push(rowPts);
    weights.push(rowW);
  }

  const surface: Surface = {
    kind: 'surface',
    id,
    degreeU: generatrix.degree,
    degreeV: 2,
    knotsU: [...generatrix.knots],
    knotsV,
    controlPoints,
    weights,
  };
  validateSurface(surface);
  return surface;
}

function orthogonalBasis(normal: Point): { u: Point; v: Point } {
  const n = unit(normal);
  const seed: Point = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = unit(cross(seed, n));
  const v = unit(cross(n, u));
  return { u, v };
}

function sampleCurvesToUvLoop(
  curves: readonly Curve[],
  samplesPerCurve: number,
  uBounds: readonly [number, number],
  vBounds: readonly [number, number],
): [number, number][] {
  const pts: [number, number][] = [];
  const clampU = (u: number) => Math.min(uBounds[1], Math.max(uBounds[0], u));
  const clampV = (v: number) => Math.min(vBounds[1], Math.max(vBounds[0], v));

  for (const curve of curves) {
    const [t0, t1] = curveDomain(curve);
    const steps = curve.degree <= 1 && curve.controlPoints.length === 2 ? 1 : samplesPerCurve;
    for (let i = 0; i < steps; i++) {
      const t = t0 + ((t1 - t0) * i) / steps;
      const p = evaluateCurve(curve, t);
      const uv: [number, number] = [clampU(p[0]), clampV(p[1])];
      const prev = pts[pts.length - 1];
      if (!prev || Math.hypot(uv[0] - prev[0], uv[1] - prev[1]) > 1e-7) {
        pts.push(uv);
      }
    }
  }
  if (pts.length > 2) {
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-7) {
      pts.pop();
    }
  }
  return pts;
}

type HPoint4 = [number, number, number, number];

function boehmInsertKnot1D(
  knots: readonly number[],
  poles: readonly HPoint4[],
  degree: number,
  t: number,
  spanIndex: number,
): { knots: number[]; poles: HPoint4[] } {
  const n = poles.length;
  const newKnots = [...knots.slice(0, spanIndex + 1), t, ...knots.slice(spanIndex + 1)];
  const newPoles: HPoint4[] = new Array(n + 1);
  for (let i = 0; i <= spanIndex - degree; i++) {
    newPoles[i] = [poles[i][0], poles[i][1], poles[i][2], poles[i][3]];
  }
  for (let i = spanIndex - degree + 1; i <= spanIndex; i++) {
    const denom = knots[i + degree] - knots[i];
    const alpha = denom > 1e-15 ? (t - knots[i]) / denom : 0;
    const prev = poles[i - 1];
    const curr = i < n ? poles[i] : poles[n - 1];
    const oneMinus = 1 - alpha;
    newPoles[i] = [
      oneMinus * prev[0] + alpha * curr[0],
      oneMinus * prev[1] + alpha * curr[1],
      oneMinus * prev[2] + alpha * curr[2],
      oneMinus * prev[3] + alpha * curr[3],
    ];
  }
  for (let i = spanIndex + 1; i <= n; i++) {
    const src = poles[i - 1];
    newPoles[i] = [src[0], src[1], src[2], src[3]];
  }
  return { knots: newKnots, poles: newPoles };
}

/**
 * Exactly clamp an unclamped/periodic B-spline along 1D using Boehm knot insertion in homogeneous
 * coordinates (preserving identical geometry on `[U[p], U[n]]`) and prune any interior knot
 * over-multiplicity `> degree` so native NURBS validation succeeds without geometry distortion.
 */
function clampAndPruneBspline1D(
  rawKnots: readonly number[],
  rawPoles: readonly HPoint4[],
  degree: number,
): { knots: number[]; poles: HPoint4[] } {
  const expected = rawPoles.length + degree + 1;
  let knots = rawKnots.slice(0, expected);
  while (knots.length < expected) knots.push(knots[knots.length - 1] ?? 1);
  for (let i = 1; i < knots.length; i++) {
    if (knots[i] < knots[i - 1]) knots[i] = knots[i - 1];
  }
  let poles: HPoint4[] = rawPoles.map(q => [q[0], q[1], q[2], q[3]]);

  const spanRange = Math.max(1, Math.abs(knots[poles.length] - knots[degree]), Math.abs(knots[degree]), Math.abs(knots[poles.length]));
  const tol = 1e-12 * spanRange;

  // 1. Clamp start at uStart = knots[degree] via exact Boehm knot insertion
  const uStart = knots[degree];
  if (knots[0] < uStart - tol) {
    let k = degree;
    while (k + 1 < poles.length && knots[k + 1] <= uStart + tol) k++;
    let sStart = 0;
    for (let i = 0; i <= k; i++) {
      if (Math.abs(knots[i] - uStart) <= tol) sStart++;
    }
    const needStart = Math.max(0, degree - sStart);
    for (let ins = 0; ins < needStart; ins++) {
      const next = boehmInsertKnot1D(knots, poles, degree, uStart, k);
      knots = next.knots;
      poles = next.poles;
      k++;
    }
    // After insertion, knots[k - degree + 1 .. k] are `degree` copies of uStart; knots[k - degree] is the single dead outer knot.
    const dropStart = Math.max(0, k - degree);
    if (dropStart > 0) {
      knots = knots.slice(dropStart);
      poles = poles.slice(dropStart);
    }
    for (let i = 0; i <= degree; i++) knots[i] = uStart;
  } else {
    for (let i = 0; i <= degree; i++) knots[i] = uStart;
  }

  // 2. Clamp end at uEnd = knots[poles.length] via exact Boehm knot insertion
  const uEnd = knots[poles.length];
  if (knots[knots.length - 1] > uEnd + tol) {
    let firstEnd = poles.length;
    while (firstEnd > degree && Math.abs(knots[firstEnd - 1] - uEnd) <= tol) firstEnd--;
    let lastEnd = poles.length;
    while (lastEnd + 1 < knots.length && Math.abs(knots[lastEnd + 1] - uEnd) <= tol) lastEnd++;
    const sEnd = lastEnd - firstEnd + 1;
    const needEnd = Math.max(0, degree - sEnd);
    const spanIdx = Math.max(degree, firstEnd - 1);
    for (let ins = 0; ins < needEnd; ins++) {
      const next = boehmInsertKnot1D(knots, poles, degree, uEnd, spanIdx);
      knots = next.knots;
      poles = next.poles;
    }
    // Active poles on [uStart, uEnd] are indices [0 .. firstEnd - 1]; single dead outer knot sits at firstEnd + degree.
    poles = poles.slice(0, firstEnd);
    knots = knots.slice(0, firstEnd + degree + 1);
    for (let i = poles.length; i < knots.length; i++) knots[i] = uEnd;
  } else {
    for (let i = poles.length; i < knots.length; i++) knots[i] = uEnd;
  }

  // 3. Prune any interior knot with multiplicity > degree
  let idx = degree + 1;
  while (idx < poles.length) {
    const val = knots[idx];
    let runEnd = idx;
    while (runEnd + 1 < poles.length && Math.abs(knots[runEnd + 1] - val) <= tol) runEnd++;
    const mult = runEnd - idx + 1;
    if (mult > degree) {
      const excess = mult - degree;
      knots.splice(idx + degree, excess);
      poles.splice(idx, excess);
      idx += degree;
    } else {
      idx = runEnd + 1;
    }
  }

  return { knots, poles };
}

function fromHomogeneous(q: HPoint4): { readonly point: Point; readonly weight: number } {
  const w = q[3] > 1e-15 ? q[3] : 1;
  return { point: [q[0] / w, q[1] / w, q[2] / w], weight: w };
}

// ---------------------------------------------------------------------------
// Main General IGES 5.3 Importer

/**
 * Parse a general ASCII IGES 5.3 file from external CAD systems (including transforms,
 * analytic curves/surfaces, Type 142/144 trimmed parametric surfaces, and Type 186 MSBO solids/topology)
 * into millimetres and native NURBS curves, surfaces, trimmed faces, and topology reports.
 */
export function importGeneralIGES(
  igesInput: string,
  options: IGESGeneralImportOptions = {},
): IGESGeneralImportResult {
  if (typeof igesInput !== 'string' || !igesInput.trim()) {
    throw igesGeneralError('EMPTY_INPUT', 'IGES input is empty.');
  }

  const maxBytes = options.maxBytes ?? 64 * 1024 * 1024;
  if (!Number.isInteger(maxBytes) || maxBytes < 1) {
    throw igesGeneralError('BUDGET', `IGES maxBytes must be a positive integer (got ${maxBytes}).`, {
      diagnosticCode: 'IGES_BUDGET_EXCEEDED',
      limit: 1,
      unit: 'count',
      recoveryHint: 'Pass a positive integer maxBytes option to importGeneralIGES.',
      context: { howToRaise: 'Pass { maxBytes: <bytes> } in IGESGeneralImportOptions.' },
    });
  }
  if (igesInput.length > maxBytes) {
    throw igesGeneralError('BUDGET', `IGES input size ${igesInput.length} bytes exceeds limit ${maxBytes} bytes.`, {
      diagnosticCode: 'IGES_BUDGET_EXCEEDED',
      measured: igesInput.length,
      limit: maxBytes,
      unit: 'count',
      recoveryHint: `Reduce IGES file size or raise maxBytes above ${igesInput.length}.`,
      context: { howToRaise: `Pass { maxBytes: ${igesInput.length} } in IGESGeneralImportOptions.` },
    });
  }
  const maxEntities = options.entityBudget ?? options.maxEntities ?? DEFAULT_MAX_ENTITIES;
  const maxRecords = options.maxRecords ?? DEFAULT_MAX_RECORDS;
  const trimSamples = options.trimSamplesPerCurve ?? DEFAULT_TRIM_SAMPLES;
  const idPrefix = (options.idPrefix ?? 'iges').replace(/[^A-Za-z0-9_]/g, '_') || 'iges';

  const rawLines = igesInput.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').filter(line => line.length > 0);
  if (rawLines.length < 5) {
    throw igesGeneralError('INVALID_FORMAT', 'Too few IGES records (expected S, G, D, P, T sections).');
  }
  if (rawLines.length > maxRecords) {
    throw igesGeneralError('BUDGET', `IGES record count ${rawLines.length} exceeds limit ${maxRecords}.`, {
      diagnosticCode: 'IGES_BUDGET_EXCEEDED',
      measured: rawLines.length,
      limit: maxRecords,
      unit: 'count',
      recoveryHint: 'Split the IGES file or pass a higher maxRecords budget option.',
    });
  }

  const globalLines: string[] = [];
  const dirLines: string[] = [];
  const paramRawByDe = new Map<number, string[]>();
  let hasStart = false;
  let hasTerminate = false;

  for (const rawLine of rawLines) {
    const line = rawLine.length < 80 ? rawLine.padEnd(80, ' ') : rawLine;
    const section = line[72];
    if (section === 'S') {
      hasStart = true;
    } else if (section === 'G') {
      globalLines.push(line.slice(0, 72));
    } else if (section === 'D') {
      dirLines.push(line);
    } else if (section === 'P') {
      const dePtr = parseIntField(line.slice(64, 72), 0);
      if (dePtr > 0) {
        const list = paramRawByDe.get(dePtr);
        if (list) list.push(line.slice(0, 64));
        else paramRawByDe.set(dePtr, [line.slice(0, 64)]);
      }
    } else if (section === 'T') {
      hasTerminate = true;
    } else {
      throw igesGeneralError('INVALID_FORMAT', `Unexpected IGES section code "${section}" in column 73.`);
    }
  }

  if (!hasStart || globalLines.length === 0 || dirLines.length === 0 || !hasTerminate) {
    throw igesGeneralError('INVALID_FORMAT', 'Missing required IGES S, G, D, or T section.');
  }
  if (dirLines.length % 2 !== 0) {
    throw igesGeneralError('BAD_DIRECTORY', `Directory section has odd line count (${dirLines.length}); each entry requires 2 lines.`);
  }

  const globalJoined = globalLines.join('');
  const { paramDelim, recordDelim, startOffset } = detectGlobalDelimiters(globalJoined);
  const globalTokens = [paramDelim, recordDelim, ...tokenizeIgesRecords(globalJoined.slice(startOffset), paramDelim, recordDelim)];

  const productName = (globalTokens[2] ?? '').trim();
  const author = (globalTokens[20] ?? '').trim();
  const modelScaleRaw = parseIgesReal(globalTokens[12], 1);
  const modelScale = modelScaleRaw > 0 ? modelScaleRaw : 1;
  // IGES 5.3 Global Field 14 (0-based index 13) is Units Flag; Field 15 (index 14) is Units Name.
  const unitFlag = parseIntField(globalTokens[13] ?? '2', 2);
  const unitInfo = UNIT_FLAG_INFO[unitFlag] ?? { name: 'mm' as IGESLengthUnit, toMM: 1 };
  const scaleToMM = unitInfo.toMM * modelScale;

  // Parse Directory Entries (2 lines each, 1-based odd sequence numbers)
  const dirMap = new Map<number, DirectoryEntry>();
  const dirOrder: DirectoryEntry[] = [];
  for (let i = 0; i < dirLines.length; i += 2) {
    const line1 = dirLines[i];
    const line2 = dirLines[i + 1];
    const dePointer = i + 1;
    const entityType = parseIntField(line1.slice(0, 8), 0);
    const paramPtr = parseIntField(line1.slice(8, 16), 0);
    const transformPtr = parseIntField(line1.slice(48, 56), 0);
    const statusRaw = line1.slice(64, 72).trim().padStart(8, '0');
    const subordinate = parseIntField(statusRaw.slice(2, 4), 0);
    const paramLineCount = parseIntField(line2.slice(24, 32), 0);
    const formNumber = parseIntField(line2.slice(32, 40), 0);
    const label = line2.slice(56, 64).trim();
    const entry: DirectoryEntry = {
      dePointer,
      entityType,
      paramPtr,
      transformPtr,
      subordinate,
      paramLineCount,
      formNumber,
      label,
    };
    dirMap.set(dePointer, entry);
    dirOrder.push(entry);
  }

  if (dirOrder.length > maxEntities) {
    throw igesGeneralError('BUDGET', `IGES directory entity count ${dirOrder.length} exceeds limit ${maxEntities}.`, {
      diagnosticCode: 'IGES_BUDGET_EXCEEDED',
      measured: dirOrder.length,
      limit: maxEntities,
      unit: 'count',
      recoveryHint: 'Reduce IGES entity count or pass a higher maxEntities/entityBudget option.',
      context: { howToRaise: `Pass { maxEntities: ${dirOrder.length} } in IGESGeneralImportOptions.` },
    });
  }

  // Parse parameter token lists per DE pointer
  const paramsByDe = new Map<number, string[]>();
  for (const [dePtr, chunks] of paramRawByDe.entries()) {
    paramsByDe.set(dePtr, tokenizeIgesRecords(chunks.join(''), paramDelim, recordDelim));
  }

  const warnings: IGESGeneralWarning[] = [];
  const entityCounts: Record<string, number> = {};
  const skippedEntities: Record<string, number> = {};
  for (const entry of dirOrder) {
    const key = String(entry.entityType);
    entityCounts[key] = (entityCounts[key] ?? 0) + 1;
    if (!SUPPORTED_ENTITY_TYPES.has(entry.entityType)) {
      skippedEntities[key] = (skippedEntities[key] ?? 0) + 1;
    }
  }
  for (const [typeStr, count] of Object.entries(skippedEntities)) {
    warnings.push({
      code: 'UNSUPPORTED_ENTITY',
      entityType: Number(typeStr),
      detail: `Skipped ${count} unsupported IGES entity record${count === 1 ? '' : 's'} of Type ${typeStr}.`,
    });
  }

  // Resolve Type 124 Transformation Matrices (with cycle detection & caching)
  const matCache = new Map<number, Mat3x4>();
  const resolveTransform = (dePtr: number, visiting = new Set<number>()): Mat3x4 => {
    if (dePtr <= 0) return IDENTITY_MAT;
    const cached = matCache.get(dePtr);
    if (cached) return cached;
    if (visiting.has(dePtr) || visiting.size > MAX_TRANSFORM_DEPTH) {
      throw igesGeneralError('TRANSFORM_CYCLE', `Cycle detected in Type 124 transform chain at DE ${dePtr}.`);
    }
    const entry = dirMap.get(dePtr);
    if (!entry || entry.entityType !== 124) return IDENTITY_MAT;
    const p = paramsByDe.get(dePtr);
    if (!p || p.length < 13) return IDENTITY_MAT;
    visiting.add(dePtr);
    const local: Mat3x4 = [
      parseIgesReal(p[1], 1), parseIgesReal(p[2], 0), parseIgesReal(p[3], 0), parseIgesReal(p[4], 0) * scaleToMM,
      parseIgesReal(p[5], 0), parseIgesReal(p[6], 1), parseIgesReal(p[7], 0), parseIgesReal(p[8], 0) * scaleToMM,
      parseIgesReal(p[9], 0), parseIgesReal(p[10], 0), parseIgesReal(p[11], 1), parseIgesReal(p[12], 0) * scaleToMM,
    ];
    const parent = entry.transformPtr > 0 ? resolveTransform(entry.transformPtr, visiting) : IDENTITY_MAT;
    const combined = entry.transformPtr > 0 ? mulMat3x4(parent, local) : local;
    matCache.set(dePtr, combined);
    return combined;
  };

  const makeId = (kind: string, dePtr: number, suffix = '') => `${idPrefix}_${kind}_d${dePtr}${suffix}`;

  const MAX_IGES_TOTAL_RESOLVED_CURVES = 100_000;
  const MAX_IGES_TOTAL_CURVE_VISITS = 200_000;
  let totalResolvedCurves = 0;
  let totalCurveVisits = 0;

  // Resolve curve entities (in model space if applyScale=true, or raw parameter space if applyScale=false for 142 UV curves)
  const resolveCurves = (dePtr: number, applyScale: boolean, depth = 0): Curve[] => {
    if (++totalCurveVisits > MAX_IGES_TOTAL_CURVE_VISITS) {
      throw igesGeneralError('BAD_PARAMETER', `IGES curve resolution budget exceeded (${MAX_IGES_TOTAL_CURVE_VISITS} visits) at DE #${dePtr}.`);
    }
    if (depth > MAX_COMPOSITE_DEPTH) {
      warnings.push({ code: 'COMPOSITE_DEPTH', dePointer: dePtr, detail: `Composite curve depth limit exceeded at DE ${dePtr}.` });
      return [];
    }
    const entry = dirMap.get(dePtr);
    if (!entry) return [];
    const p = paramsByDe.get(dePtr);
    if (!p || p.length < 2) return [];
    const s = applyScale ? scaleToMM : 1;
    const mat = applyScale ? resolveTransform(entry.transformPtr) : IDENTITY_MAT;
    const pt = (x: number, y: number, z: number): Point => applyMat3x4(mat, [x * s, y * s, z * s]);

    try {
      if (entry.entityType === 110) {
        if (p.length < 7) return [];
        const a = pt(parseIgesReal(p[1]), parseIgesReal(p[2]), parseIgesReal(p[3]));
        const b = pt(parseIgesReal(p[4]), parseIgesReal(p[5]), parseIgesReal(p[6]));
        if (len(sub(b, a)) <= 1e-12) return [];
        return [makeLineCurve(makeId('line', dePtr), a, b)];
      }

      if (entry.entityType === 100) {
        if (p.length < 8) return [];
        const zt = parseIgesReal(p[1]) * s;
        const x0 = parseIgesReal(p[2]) * s;
        const y0 = parseIgesReal(p[3]) * s;
        const x1 = parseIgesReal(p[4]) * s;
        const y1 = parseIgesReal(p[5]) * s;
        const x2 = parseIgesReal(p[6]) * s;
        const y2 = parseIgesReal(p[7]) * s;
        const radius = Math.hypot(x1 - x0, y1 - y0);
        if (!(radius > 1e-9)) return [];
        const aStart = Math.atan2(y1 - y0, x1 - x0);
        const aEnd = Math.atan2(y2 - y0, x2 - x0);
        let sweep = aEnd - aStart;
        if (Math.hypot(x2 - x1, y2 - y1) <= 1e-7 * Math.max(1, radius)) {
          sweep = Math.PI * 2;
        } else {
          while (sweep <= 0) sweep += Math.PI * 2;
        }
        const center = applyMat3x4(mat, [x0, y0, zt]);
        const uAxis = unit(applyMat3x4Dir(mat, [1, 0, 0]));
        const vAxis = unit(applyMat3x4Dir(mat, [0, 1, 0]));
        return [makeArcCurve(makeId('arc', dePtr), center, uAxis, vAxis, radius, aStart, sweep)];
      }

      const MAX_IGES_DEGREE = 32;
      const MAX_IGES_CURVE_POLES = 100_000;
      const MAX_IGES_COMPOSITE_CHILDREN = 100_000;

      if (entry.entityType === 102) {
        const count = parseIntField(p[1], 0);
        if (count < 0 || count > MAX_IGES_COMPOSITE_CHILDREN || 2 + count > p.length) {
          throw igesGeneralError('BAD_PARAMETER', `IGES Type 102 composite curve count ${count} exceeds available parameters (${p.length}) at DE #${dePtr}.`);
        }
        const out: Curve[] = [];
        for (let k = 0; k < count; k++) {
          const subDe = parseIntField(p[2 + k], 0);
          if (subDe > 0) {
            const subCurves = resolveCurves(subDe, applyScale, depth + 1);
            for (let si = 0; si < subCurves.length; si++) {
              if (++totalResolvedCurves > MAX_IGES_TOTAL_RESOLVED_CURVES) {
                throw igesGeneralError('BAD_PARAMETER', `IGES Type 102 composite curve expansion exceeded limit (${MAX_IGES_TOTAL_RESOLVED_CURVES} curves) at DE #${dePtr}.`);
              }
              out.push(subCurves[si]);
            }
          }
        }
        return out;
      }

      if (entry.entityType === 126) {
        const k = parseIntField(p[1], 0); // upper index of sum (poleCount = k + 1)
        const m = parseIntField(p[2], 1); // degree
        const poleCount = k + 1;
        const knotCount = k + m + 2;
        if (k < 1 || poleCount < 2 || m < 1) return [];
        if (m > MAX_IGES_DEGREE || poleCount > MAX_IGES_CURVE_POLES) {
          throw igesGeneralError('BAD_PARAMETER', `IGES Type 126 B-spline curve exceeds safe bounds (poles=${poleCount}, degree=${m}) at DE #${dePtr}.`);
        }
        const needed = 7 + knotCount + 4 * poleCount;
        if (!Number.isSafeInteger(needed) || needed > p.length) {
          throw igesGeneralError('BAD_PARAMETER', `IGES Type 126 B-spline curve requires ${needed} parameters but only ${p.length} are present at DE #${dePtr}.`);
        }
        let cursor = 7;
        const rawKnots: number[] = [];
        for (let i = 0; i < knotCount; i++) rawKnots.push(parseIgesReal(p[cursor++], 0));
        const weights: number[] = [];
        for (let i = 0; i < poleCount; i++) {
          const w = parseIgesReal(p[cursor++], 1);
          weights.push(w > 0 ? w : 1);
        }
        const controlPoints: Point[] = [];
        for (let i = 0; i < poleCount; i++) {
          const x = parseIgesReal(p[cursor++], 0);
          const y = parseIgesReal(p[cursor++], 0);
          const z = parseIgesReal(p[cursor++], 0);
          controlPoints.push(pt(x, y, z));
        }
        const rawHomog: HPoint4[] = controlPoints.map((p3, i) => {
          const w = weights[i];
          return [p3[0] * w, p3[1] * w, p3[2] * w, w];
        });
        const clamped = clampAndPruneBspline1D(rawKnots, rawHomog, m);
        const clampedPts: Point[] = [];
        const clampedWeights: number[] = [];
        for (const q of clamped.poles) {
          const { point, weight } = fromHomogeneous(q);
          clampedPts.push(point);
          clampedWeights.push(weight);
        }
        const curve: Curve = {
          kind: 'curve',
          id: makeId('curve', dePtr),
          degree: m,
          knots: clamped.knots,
          controlPoints: clampedPts,
          weights: clampedWeights,
        };
        validateCurve(curve);
        return [curve];
      }
    } catch (err) {
      if (isIGESGeneralError(err)) throw err;
      warnings.push({
        code: 'CURVE_CONVERSION_FAILED',
        entityType: entry.entityType,
        dePointer: dePtr,
        detail: err instanceof Error ? err.message : String(err),
      });
    }
    return [];
  };

  // Resolve surface entities into native NURBS Surface (mm)
  const resolveSurface = (dePtr: number, hintPoints?: readonly Point[]): Surface | null => {
    const entry = dirMap.get(dePtr);
    if (!entry) return null;
    const p = paramsByDe.get(dePtr);
    if (!p || p.length < 2) return null;
    const mat = resolveTransform(entry.transformPtr);

    try {
      if (entry.entityType === 128) {
        const MAX_IGES_SURFACE_DEGREE = 32;
        const MAX_IGES_SURFACE_POLES = 250_000;
        const k1 = parseIntField(p[1], 0); // nu - 1
        const k2 = parseIntField(p[2], 0); // nv - 1
        const m1 = parseIntField(p[3], 1); // degreeU
        const m2 = parseIntField(p[4], 1); // degreeV
        const nu = k1 + 1;
        const nv = k2 + 1;
        if (k1 < 1 || k2 < 1 || nu < 2 || nv < 2 || m1 < 1 || m2 < 1) return null;
        const totalPoles = nu * nv;
        if (m1 > MAX_IGES_SURFACE_DEGREE || m2 > MAX_IGES_SURFACE_DEGREE || !Number.isSafeInteger(totalPoles) || totalPoles > MAX_IGES_SURFACE_POLES) {
          throw igesGeneralError('BAD_PARAMETER', `IGES Type 128 B-spline surface exceeds safe bounds (nu=${nu}, nv=${nv}, degU=${m1}, degV=${m2}) at DE #${dePtr}.`);
        }
        const needed = 10 + (nu + m1 + 1) + (nv + m2 + 1) + 4 * totalPoles;
        if (!Number.isSafeInteger(needed) || needed > p.length) {
          throw igesGeneralError('BAD_PARAMETER', `IGES Type 128 B-spline surface requires ${needed} parameters but only ${p.length} are present at DE #${dePtr}.`);
        }
        let cursor = 10;
        const rawKnotsU: number[] = [];
        for (let i = 0; i < nu + m1 + 1; i++) rawKnotsU.push(parseIgesReal(p[cursor++], 0));
        const rawKnotsV: number[] = [];
        for (let i = 0; i < nv + m2 + 1; i++) rawKnotsV.push(parseIgesReal(p[cursor++], 0));

        const weights: number[][] = Array.from({ length: nu }, () => new Array<number>(nv).fill(1));
        for (let v = 0; v < nv; v++) {
          for (let u = 0; u < nu; u++) {
            const w = parseIgesReal(p[cursor++], 1);
            weights[u][v] = w > 0 ? w : 1;
          }
        }
        const controlPoints: Point[][] = Array.from({ length: nu }, () => new Array<Point>(nv));
        for (let v = 0; v < nv; v++) {
          for (let u = 0; u < nu; u++) {
            const x = parseIgesReal(p[cursor++], 0) * scaleToMM;
            const y = parseIgesReal(p[cursor++], 0) * scaleToMM;
            const z = parseIgesReal(p[cursor++], 0) * scaleToMM;
            controlPoints[u][v] = applyMat3x4(mat, [x, y, z]);
          }
        }
        // Exact Boehm clamping + over-multiplicity pruning along U for every V column, then along V for every U row.
        let knotsU: number[] = rawKnotsU;
        const gridU: HPoint4[][] = [];
        for (let v = 0; v < nv; v++) {
          const col: HPoint4[] = [];
          for (let u = 0; u < nu; u++) {
            const p3 = controlPoints[u][v];
            const w = weights[u][v];
            col.push([p3[0] * w, p3[1] * w, p3[2] * w, w]);
          }
          const clampedU = clampAndPruneBspline1D(rawKnotsU, col, m1);
          if (v === 0) knotsU = clampedU.knots;
          gridU.push(clampedU.poles);
        }
        const nuClamped = gridU[0].length;
        let knotsV: number[] = rawKnotsV;
        const finalPoints: Point[][] = [];
        const finalWeights: number[][] = [];
        for (let u = 0; u < nuClamped; u++) {
          const row: HPoint4[] = [];
          for (let v = 0; v < nv; v++) row.push(gridU[v][u]);
          const clampedV = clampAndPruneBspline1D(rawKnotsV, row, m2);
          if (u === 0) knotsV = clampedV.knots;
          const rowPts: Point[] = [];
          const rowW: number[] = [];
          for (const q of clampedV.poles) {
            const { point, weight } = fromHomogeneous(q);
            rowPts.push(point);
            rowW.push(weight);
          }
          finalPoints.push(rowPts);
          finalWeights.push(rowW);
        }
        const surface: Surface = {
          kind: 'surface',
          id: makeId('surf', dePtr),
          degreeU: m1,
          degreeV: m2,
          knotsU,
          knotsV,
          controlPoints: finalPoints,
          weights: finalWeights,
        };
        validateSurface(surface);
        return surface;
      }

      if (entry.entityType === 108) {
        // Bounded plane: A*x + B*y + C*z = D, PTR (optional boundary curve), X,Y,Z, SIZE
        const a = parseIgesReal(p[1], 0);
        const b = parseIgesReal(p[2], 0);
        const c = parseIgesReal(p[3], 1);
        const d = parseIgesReal(p[4], 0) * scaleToMM;
        const bndPtr = parseIntField(p[5], 0);
        const nLen = Math.hypot(a, b, c);
        if (!(nLen > 1e-12)) return null;
        const nLocal: Point = [a / nLen, b / nLen, c / nLen];
        const oLocal: Point = scale(nLocal, d / nLen);
        const origin = applyMat3x4(mat, oLocal);
        const normal = unit(applyMat3x4Dir(mat, nLocal));
        const { u: uVec, v: vVec } = orthogonalBasis(normal);

        const samplePts: Point[] = hintPoints ? [...hintPoints] : [];
        if (bndPtr > 0) {
          for (const crv of resolveCurves(bndPtr, true)) {
            samplePts.push(...crv.controlPoints);
          }
        }
        let uMin = -10, uMax = 10, vMin = -10, vMax = 10;
        if (samplePts.length >= 2) {
          uMin = Infinity; uMax = -Infinity; vMin = Infinity; vMax = -Infinity;
          for (const sp of samplePts) {
            const rel = sub(sp, origin);
            const uVal = dot(rel, uVec);
            const vVal = dot(rel, vVec);
            if (uVal < uMin) uMin = uVal;
            if (uVal > uMax) uMax = uVal;
            if (vVal < vMin) vMin = vVal;
            if (vVal > vMax) vMax = vVal;
          }
          if (uMax - uMin < 1e-4) { uMin -= 5; uMax += 5; }
          if (vMax - vMin < 1e-4) { vMin -= 5; vMax += 5; }
        }
        return makePlanarPatch(makeId('plane', dePtr), origin, uVec, vVec, uMin, uMax, vMin, vMax);
      }

      if (entry.entityType === 190) {
        // Plane Surface (MSBO): DELOC (Type 116 Point DE), DENORM (Type 123 Direction DE), optional DEREFD
        const locDe = parseIntField(p[1], 0);
        const normDe = parseIntField(p[2], 0);
        const locP = paramsByDe.get(locDe);
        const normP = paramsByDe.get(normDe);
        if (!locP || !normP) return null;
        const origin = applyMat3x4(mat, [
          parseIgesReal(locP[1]) * scaleToMM,
          parseIgesReal(locP[2]) * scaleToMM,
          parseIgesReal(locP[3]) * scaleToMM,
        ]);
        const normal = unit(applyMat3x4Dir(mat, [
          parseIgesReal(normP[1], 0),
          parseIgesReal(normP[2], 0),
          parseIgesReal(normP[3], 1),
        ]));
        const { u: uVec, v: vVec } = orthogonalBasis(normal);
        let uMin = -10, uMax = 10, vMin = -10, vMax = 10;
        if (hintPoints && hintPoints.length >= 2) {
          uMin = Infinity; uMax = -Infinity; vMin = Infinity; vMax = -Infinity;
          for (const sp of hintPoints) {
            const rel = sub(sp, origin);
            const uVal = dot(rel, uVec);
            const vVal = dot(rel, vVec);
            if (uVal < uMin) uMin = uVal;
            if (uVal > uMax) uMax = uVal;
            if (vVal < vMin) vMin = vVal;
            if (vVal > vMax) vMax = vVal;
          }
          if (uMax - uMin < 1e-4) { uMin -= 5; uMax += 5; }
          if (vMax - vMin < 1e-4) { vMin -= 5; vMax += 5; }
        }
        return makePlanarPatch(makeId('msbo_plane', dePtr), origin, uVec, vVec, uMin, uMax, vMin, vMax);
      }

      if (entry.entityType === 192) {
        // Right Circular Cylindrical Surface (MSBO): DELOC (116), DEAXIS (123), RADIUS, optional DEREFD
        const locDe = parseIntField(p[1], 0);
        const axisDe = parseIntField(p[2], 0);
        const radius = parseIgesReal(p[3], 1) * scaleToMM;
        const locP = paramsByDe.get(locDe);
        const axisP = paramsByDe.get(axisDe);
        if (!locP || !axisP || !(radius > 1e-9)) return null;
        const origin = applyMat3x4(mat, [
          parseIgesReal(locP[1]) * scaleToMM,
          parseIgesReal(locP[2]) * scaleToMM,
          parseIgesReal(locP[3]) * scaleToMM,
        ]);
        const axisUnit = unit(applyMat3x4Dir(mat, [
          parseIgesReal(axisP[1], 0),
          parseIgesReal(axisP[2], 0),
          parseIgesReal(axisP[3], 1),
        ]));
        const { u: refDir } = orthogonalBasis(axisUnit);
        let zMin = 0, zMax = 10;
        if (hintPoints && hintPoints.length >= 2) {
          zMin = Infinity; zMax = -Infinity;
          for (const sp of hintPoints) {
            const zVal = dot(sub(sp, origin), axisUnit);
            if (zVal < zMin) zMin = zVal;
            if (zVal > zMax) zMax = zVal;
          }
          if (zMax - zMin < 1e-4) { zMin -= 5; zMax += 5; }
        }
        return makeCylinderPatch(makeId('msbo_cyl', dePtr), origin, axisUnit, refDir, radius, zMin, zMax);
      }

      if (entry.entityType === 122) {
        // Tabulated Cylinder: DE (generatrix curve), LX, LY, LZ (end point of directrix from curve start)
        const genDe = parseIntField(p[1], 0);
        const genCurves = resolveCurves(genDe, true);
        if (!genCurves.length) return null;
        const gen = genCurves[0];
        const endPt = applyMat3x4(mat, [
          parseIgesReal(p[2]) * scaleToMM,
          parseIgesReal(p[3]) * scaleToMM,
          parseIgesReal(p[4]) * scaleToMM,
        ]);
        const startPt = gen.controlPoints[0];
        const offsetVec = sub(endPt, startPt);
        if (len(offsetVec) <= 1e-9) return null;
        return makeTabulatedCylinderSurface(makeId('tabcyl', dePtr), gen, offsetVec);
      }

      if (entry.entityType === 118) {
        // Ruled Surface: DE1, DE2
        const c1 = resolveCurves(parseIntField(p[1], 0), true);
        const c2 = resolveCurves(parseIntField(p[2], 0), true);
        if (!c1.length || !c2.length) return null;
        return makeRuledSurface(makeId('ruled', dePtr), c1[0], c2[0]);
      }

      if (entry.entityType === 120) {
        // Surface of Revolution: L (axis Line 110 DE), C (generatrix curve DE), SA, TA (radians)
        const axisDe = parseIntField(p[1], 0);
        const genDe = parseIntField(p[2], 0);
        const sa = parseIgesReal(p[3], 0);
        const ta = parseIgesReal(p[4], Math.PI * 2);
        const axisCurves = resolveCurves(axisDe, true);
        const genCurves = resolveCurves(genDe, true);
        if (!axisCurves.length || !genCurves.length) return null;
        const a0 = axisCurves[0].controlPoints[0];
        const a1 = axisCurves[0].controlPoints[axisCurves[0].controlPoints.length - 1];
        const axisDir = sub(a1, a0);
        if (len(axisDir) <= 1e-9) return null;
        return makeRevolutionSurface(makeId('rev', dePtr), genCurves[0], a0, unit(axisDir), sa, ta);
      }
    } catch (err) {
      if (isIGESGeneralError(err)) throw err;
      warnings.push({
        code: 'SURFACE_CONVERSION_FAILED',
        entityType: entry.entityType,
        dePointer: dePtr,
        detail: err instanceof Error ? err.message : String(err),
      });
    }
    return null;
  };

  // Track which DEs are consumed as children of 144 / 186 / 102 so we don't emit duplicates
  const consumedDe = new Set<number>();

  // Recursively mark a curve (and any Type 102 composite curve children) as consumed by a trim/loop.
  const markCurveConsumed = (dePtr: number, depth = 0): void => {
    if (dePtr <= 0 || depth > MAX_COMPOSITE_DEPTH || consumedDe.has(dePtr)) return;
    consumedDe.add(dePtr);
    const ent = dirMap.get(dePtr);
    if (ent?.entityType === 102) {
      const cp = paramsByDe.get(dePtr);
      if (cp && cp.length >= 2) {
        const count = parseIntField(cp[1], 0);
        if (count < 0 || 2 + count > cp.length) {
          throw igesGeneralError('BAD_PARAMETER', `IGES Type 102 composite curve count ${count} exceeds available parameters (${cp.length}) at DE #${dePtr}.`);
        }
        for (let i = 0; i < count; i++) {
          markCurveConsumed(parseIntField(cp[2 + i], 0), depth + 1);
        }
      }
    }
  };

  // Resolve Type 142 Curve on Parametric Surface -> UV loop & 3D boundary curves
  const resolveCurveOnSurface = (
    de142: number,
    baseSurface: Surface,
    keep: 'inside' | 'outside',
  ): { uvLoop: IGESTrimLoopUv | null; curves3d: Curve[] } => {
    const entry = dirMap.get(de142);
    const p = paramsByDe.get(de142);
    if (!entry || entry.entityType !== 142 || !p || p.length < 5) {
      return { uvLoop: null, curves3d: [] };
    }
    const bptr = parseIntField(p[3], 0); // 2D parameter-space curve(s)
    const cptr = parseIntField(p[4], 0); // 3D model-space curve(s)
    markCurveConsumed(bptr);
    markCurveConsumed(cptr);
    const dom = surfaceDomain(baseSurface);
    const uvCurves = bptr > 0 ? resolveCurves(bptr, false) : [];
    const curves3d = cptr > 0 ? resolveCurves(cptr, true) : [];
    let uvLoop: IGESTrimLoopUv | null = null;
    if (uvCurves.length > 0) {
      const uv = sampleCurvesToUvLoop(uvCurves, trimSamples, dom.u, dom.v);
      if (uv.length >= 3) {
        uvLoop = { uv, keep };
      }
    }
    return { uvLoop, curves3d };
  };

  const trimmedFaces: IGESTrimmedFace[] = [];
  const solids: IGESTopologySolid[] = [];

  // 1) Process Type 186 Manifold Solid B-Rep Objects (MSBO)
  for (const entry of dirOrder) {
    if (entry.entityType !== 186) continue;
    const p = paramsByDe.get(entry.dePointer);
    if (!p || p.length < 4) continue;
    const outerShellDe = parseIntField(p[1], 0);
    const voidCount = parseIntField(p[3], 0);
    if (voidCount < 0 || 4 + voidCount * 2 > p.length) {
      throw igesGeneralError('BAD_PARAMETER', `IGES Type 186 void shell count ${voidCount} exceeds available parameters (${p.length}) at DE #${entry.dePointer}.`);
    }
    const shellDes: number[] = [];
    if (outerShellDe > 0) shellDes.push(outerShellDe);
    for (let v = 0; v < voidCount; v++) {
      const vShellDe = parseIntField(p[4 + v * 2], 0);
      if (vShellDe > 0) shellDes.push(vShellDe);
    }

    const vertexKeys = new Set<string>();
    const edgeKeys = new Set<string>();
    const solidFaces: IGESTrimmedFace[] = [];
    let loopCount = 0;

    // Helper to look up vertex coordinates from Type 502 Vertex List
    const readVertex502 = (vListDe: number, vIndex1Based: number): Point | null => {
      const vp = paramsByDe.get(vListDe);
      if (!vp || vp.length < 5) return null;
      const base = 2 + (vIndex1Based - 1) * 3;
      if (base + 2 >= vp.length) return null;
      const vEntry = dirMap.get(vListDe);
      const vMat = vEntry ? resolveTransform(vEntry.transformPtr) : IDENTITY_MAT;
      vertexKeys.add(`${vListDe}:${vIndex1Based}`);
      return applyMat3x4(vMat, [
        parseIgesReal(vp[base]) * scaleToMM,
        parseIgesReal(vp[base + 1]) * scaleToMM,
        parseIgesReal(vp[base + 2]) * scaleToMM,
      ]);
    };

    // Helper to read an edge from Type 504 Edge List
    const readEdge504 = (eListDe: number, eIndex1Based: number): { curveDe: number; start: Point | null; end: Point | null } | null => {
      const ep = paramsByDe.get(eListDe);
      if (!ep || ep.length < 7) return null;
      const base = 2 + (eIndex1Based - 1) * 5;
      if (base + 4 >= ep.length) return null;
      edgeKeys.add(`${eListDe}:${eIndex1Based}`);
      const curveDe = parseIntField(ep[base], 0);
      const svList = parseIntField(ep[base + 1], 0);
      const svIdx = parseIntField(ep[base + 2], 1);
      const tvList = parseIntField(ep[base + 3], 0);
      const tvIdx = parseIntField(ep[base + 4], 1);
      return {
        curveDe,
        start: readVertex502(svList, svIdx),
        end: readVertex502(tvList, tvIdx),
      };
    };

    for (const shellDe of shellDes) {
      consumedDe.add(shellDe);
      const sp = paramsByDe.get(shellDe);
      if (!sp || sp.length < 3) continue;
      const faceCountInShell = parseIntField(sp[1], 0);
      if (faceCountInShell < 0 || 2 + faceCountInShell * 2 > sp.length) {
        throw igesGeneralError('BAD_PARAMETER', `IGES Type 514 shell face count ${faceCountInShell} exceeds available parameters (${sp.length}) at DE #${shellDe}.`);
      }
      for (let fi = 0; fi < faceCountInShell; fi++) {
        const faceDe = parseIntField(sp[2 + fi * 2], 0);
        if (faceDe <= 0) continue;
        consumedDe.add(faceDe);
        const fp = paramsByDe.get(faceDe);
        if (!fp || fp.length < 4) continue;
        const surfDe = parseIntField(fp[1], 0);
        const nLoops = parseIntField(fp[2], 0);
        if (nLoops < 0 || 4 + nLoops > fp.length) {
          throw igesGeneralError('BAD_PARAMETER', `IGES Type 510 face loop count ${nLoops} exceeds available parameters (${fp.length}) at DE #${faceDe}.`);
        }
        consumedDe.add(surfDe);

        // Gather boundary vertices & 3D edge curves from Type 508 Loops
        const hintPts: Point[] = [];
        const loopCurvesList: Curve[][] = [];
        const loopUvCurvesList: Curve[][] = [];

        for (let li = 0; li < nLoops; li++) {
          const loopDe = parseIntField(fp[4 + li], 0);
          if (loopDe <= 0) continue;
          consumedDe.add(loopDe);
          loopCount++;
          const lp = paramsByDe.get(loopDe);
          if (!lp || lp.length < 3) continue;
          const tupleCount = parseIntField(lp[1], 0);
          if (tupleCount < 0 || 2 + tupleCount * 5 > lp.length) {
            throw igesGeneralError('BAD_PARAMETER', `IGES Type 508 loop tuple count ${tupleCount} exceeds available parameters (${lp.length}) at DE #${loopDe}.`);
          }
          let cursor = 2;
          const curves3d: Curve[] = [];
          const uvCurves: Curve[] = [];
          for (let ti = 0; ti < tupleCount; ti++) {
            if (cursor + 5 > lp.length) {
              throw igesGeneralError('BAD_PARAMETER', `IGES Type 508 loop tuple #${ti} truncated (cursor=${cursor}, params=${lp.length}) at DE #${loopDe}.`);
            }
            const tupleType = parseIntField(lp[cursor++], 0);
            const listDe = parseIntField(lp[cursor++], 0);
            const listIdx = parseIntField(lp[cursor++], 1);
            cursor++; // orientation flag
            const kParamCurves = parseIntField(lp[cursor++], 0);
            if (kParamCurves < 0 || cursor + kParamCurves * 2 > lp.length) {
              throw igesGeneralError('BAD_PARAMETER', `IGES Type 508 parametric curve count ${kParamCurves} exceeds available parameters (${lp.length - cursor}) at DE #${loopDe}.`);
            }
            for (let pi = 0; pi < kParamCurves; pi++) {
              cursor++; // iso flag
              const paramCurveDe = parseIntField(lp[cursor++], 0);
              if (paramCurveDe > 0) {
                consumedDe.add(paramCurveDe);
                uvCurves.push(...resolveCurves(paramCurveDe, false));
              }
            }
            if (tupleType === 0) {
              const edge = readEdge504(listDe, listIdx);
              if (edge) {
                if (edge.start) hintPts.push(edge.start);
                if (edge.end) hintPts.push(edge.end);
                if (edge.curveDe > 0) {
                  consumedDe.add(edge.curveDe);
                  curves3d.push(...resolveCurves(edge.curveDe, true));
                }
              }
            } else if (tupleType === 1) {
              const vPt = readVertex502(listDe, listIdx);
              if (vPt) hintPts.push(vPt);
            }
          }
          loopCurvesList.push(curves3d);
          loopUvCurvesList.push(uvCurves);
        }

        const faceSurface = resolveSurface(surfDe, hintPts);
        if (faceSurface) {
          const dom = surfaceDomain(faceSurface);
          let outerLoop: IGESTrimLoopUv | null = null;
          const innerLoops: IGESTrimLoopUv[] = [];
          for (let li = 0; li < loopUvCurvesList.length; li++) {
            if (loopUvCurvesList[li].length > 0) {
              const uv = sampleCurvesToUvLoop(loopUvCurvesList[li], trimSamples, dom.u, dom.v);
              if (uv.length >= 3) {
                const loopObj: IGESTrimLoopUv = { uv, keep: li === 0 ? 'inside' : 'outside' };
                if (li === 0) outerLoop = loopObj;
                else innerLoops.push(loopObj);
              }
            }
          }
          const faceEntry = dirMap.get(faceDe);
          solidFaces.push({
            id: makeId('msbo_face', faceDe),
            label: faceEntry?.label || `MSBO_F${fi + 1}`,
            dePointer: faceDe,
            surface: faceSurface,
            outerLoop,
            innerLoops,
            outerCurves3d: loopCurvesList[0] ?? [],
            innerCurves3d: loopCurvesList.slice(1),
          });
        }
      }
    }

    const vCount = vertexKeys.size;
    const eCount = edgeKeys.size;
    const fCount = solidFaces.length;
    const euler = vCount - eCount + fCount;
    solids.push({
      id: makeId('msbo', entry.dePointer),
      label: entry.label || `MSBO_${entry.dePointer}`,
      dePointer: entry.dePointer,
      shellCount: shellDes.length,
      voidShellCount: voidCount,
      faceCount: fCount,
      loopCount,
      edgeCount: eCount,
      vertexCount: vCount,
      eulerCharacteristic: euler,
      closedShell: fCount >= 4 && euler === 2,
      faces: solidFaces,
    });
  }

  // 2) Process Type 144 Trimmed Parametric Surfaces
  for (const entry of dirOrder) {
    if (entry.entityType !== 144 || consumedDe.has(entry.dePointer)) continue;
    const p = paramsByDe.get(entry.dePointer);
    if (!p || p.length < 5) continue;
    const ptsDe = parseIntField(p[1], 0);
    const n1 = parseIntField(p[2], 0); // 0 = outer boundary is natural surface boundary, 1 = explicit PTO
    const n2 = parseIntField(p[3], 0); // number of inner holes
    const ptoDe = parseIntField(p[4], 0);
    consumedDe.add(ptsDe);
    if (ptoDe > 0) consumedDe.add(ptoDe);

    const baseSurface = resolveSurface(ptsDe);
    if (!baseSurface) continue;

    let outerLoop: IGESTrimLoopUv | null = null;
    let outerCurves3d: Curve[] = [];
    if (n1 === 1 && ptoDe > 0) {
      const outerRes = resolveCurveOnSurface(ptoDe, baseSurface, 'inside');
      outerLoop = outerRes.uvLoop;
      outerCurves3d = outerRes.curves3d;
      if (!outerLoop && outerCurves3d.length === 0) {
        warnings.push({
          code: 'IGES_TRIMMED_SURFACE_UNSUPPORTED',
          entityType: 144,
          dePointer: entry.dePointer,
          detail: `Type 144 trimmed surface DE ${entry.dePointer} outer trim curve DE ${ptoDe} uses an unsupported curve entity type.`,
        });
      }
    }

    const innerLoops: IGESTrimLoopUv[] = [];
    const innerCurves3d: Curve[][] = [];
    if (n2 < 0 || 5 + n2 > p.length) {
      throw igesGeneralError('BAD_PARAMETER', `IGES Type 144 inner loop count ${n2} exceeds available parameters (${p.length}) at DE #${entry.dePointer}.`);
    }
    for (let hi = 0; hi < n2; hi++) {
      const ptiDe = parseIntField(p[5 + hi], 0);
      if (ptiDe <= 0) continue;
      consumedDe.add(ptiDe);
      const innerRes = resolveCurveOnSurface(ptiDe, baseSurface, 'outside');
      if (innerRes.uvLoop) innerLoops.push(innerRes.uvLoop);
      if (innerRes.curves3d.length > 0) innerCurves3d.push(innerRes.curves3d);
    }

    trimmedFaces.push({
      id: makeId('trimmed', entry.dePointer),
      label: entry.label || `TRIM_${entry.dePointer}`,
      dePointer: entry.dePointer,
      surface: baseSurface,
      outerLoop,
      innerLoops,
      outerCurves3d,
      innerCurves3d,
    });
  }

  // 3) Collect standalone (independent, unconsumed) curves and untrimmed surfaces
  const curves: Curve[] = [];
  const surfaces: Surface[] = [];
  const curveLabels: Record<string, string> = {};
  const surfaceLabels: Record<string, string> = {};

  for (const entry of dirOrder) {
    if (consumedDe.has(entry.dePointer)) continue;
    // Skip physically dependent helper entities (subordinate === 1 or 3) that belong to composites/trims/MSBO
    if (entry.subordinate === 1 || entry.subordinate === 3) continue;

    if (entry.entityType === 110 || entry.entityType === 100 || entry.entityType === 102 || entry.entityType === 126) {
      const resolved = resolveCurves(entry.dePointer, true);
      for (const crv of resolved) {
        curves.push(crv);
        if (entry.label) curveLabels[crv.id] = entry.label;
      }
    } else if (
      entry.entityType === 128 ||
      entry.entityType === 108 ||
      entry.entityType === 118 ||
      entry.entityType === 120 ||
      entry.entityType === 122 ||
      entry.entityType === 190 ||
      entry.entityType === 192
    ) {
      const surf = resolveSurface(entry.dePointer);
      if (surf) {
        surfaces.push(surf);
        if (entry.label) surfaceLabels[surf.id] = entry.label;
      }
    }
  }

  return {
    contract: IGES_GENERAL_IMPORTER_VERSION,
    format: 'IGES 5.3 ASCII',
    generalIGESConformance: true,
    units: unitInfo.name,
    unitFlag,
    scaleToMM,
    productName,
    author,
    entityCounts,
    curves,
    surfaces,
    curveLabels,
    surfaceLabels,
    trimmedFaces,
    solids,
    skippedEntities,
    warnings,
  };
}

/** Result of sewing IGES 5.3 Type 124/142/144 trimmed & untrimmed surfaces into a B-Rep open sheet. */
export interface IGESBrepImportResult {
  readonly brep: Brep;
  readonly iges: IGESGeneralImportResult;
  readonly faceCount: number;
  readonly sewnEdgeCount: number;
  readonly valid: boolean;
  readonly issues: readonly string[];
}

function buildTrimLoopCurvesFromUv(
  surface: Surface,
  uv: readonly (readonly [number, number])[],
  prefix: string,
  tol: number,
): Curve[] {
  const pts: Point[] = [];
  for (let i = 0; i < uv.length; i++) {
    const p = evaluateSurface(surface, uv[i][0], uv[i][1]);
    if (pts.length === 0 || len(sub(p, pts[pts.length - 1])) > tol) {
      pts.push(p);
    }
  }
  while (pts.length > 1 && len(sub(pts[pts.length - 1], pts[0])) <= tol) pts.pop();
  if (pts.length < 3) return [];
  const curves: Curve[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (len(sub(b, a)) > tol) curves.push(lineCurve(`${prefix}_e${i}`, a, b));
  }
  return curves;
}

function isClampedKnotVector(knots: readonly number[], degree: number): boolean {
  if (knots.length < 2 * (degree + 1)) return false;
  const k0 = knots[0];
  const k1 = knots[knots.length - 1];
  if (!(k1 > k0)) return false;
  const eps = 1e-9 * Math.max(1, Math.abs(k0), Math.abs(k1));
  for (let i = 1; i <= degree; i++) {
    if (Math.abs(knots[i] - k0) > eps) return false;
    if (Math.abs(knots[knots.length - 1 - i] - k1) > eps) return false;
  }
  return true;
}

function makeExactIsoCurve(
  id: string,
  degree: number,
  knots: readonly number[],
  controlPoints: readonly Point[],
  weights: readonly number[],
  reverse: boolean,
): Curve {
  if (!reverse) {
    return {
      kind: 'curve',
      id,
      degree,
      knots: [...knots],
      controlPoints: controlPoints.map(p => [p[0], p[1], p[2]] as Point),
      weights: [...weights],
    };
  }
  const k0 = knots[0];
  const k1 = knots[knots.length - 1];
  const revKnots: number[] = new Array(knots.length);
  for (let i = 0; i < knots.length; i++) {
    revKnots[i] = k0 + k1 - knots[knots.length - 1 - i];
  }
  const revPts: Point[] = new Array(controlPoints.length);
  const revW: number[] = new Array(weights.length);
  for (let i = 0; i < controlPoints.length; i++) {
    const src = controlPoints[controlPoints.length - 1 - i];
    revPts[i] = [src[0], src[1], src[2]];
    revW[i] = weights[weights.length - 1 - i];
  }
  return {
    kind: 'curve',
    id,
    degree,
    knots: revKnots,
    controlPoints: revPts,
    weights: revW,
  };
}

function isDegenerateCurve(curve: Curve, tol: number): boolean {
  const [t0, t1] = curveDomain(curve);
  const p0 = evaluateCurve(curve, t0);
  for (const frac of [0.25, 0.5, 0.75, 1]) {
    if (len(sub(evaluateCurve(curve, t0 + (t1 - t0) * frac), p0)) > tol) return false;
  }
  return true;
}

function buildNaturalBoundaryCurves(surface: Surface, prefix: string, tol: number): Curve[] {
  const nU = surface.controlPoints.length;
  const nV = nU > 0 ? surface.controlPoints[0].length : 0;
  if (
    nU >= surface.degreeU + 1
    && nV >= surface.degreeV + 1
    && isClampedKnotVector(surface.knotsU, surface.degreeU)
    && isClampedKnotVector(surface.knotsV, surface.degreeV)
  ) {
    const wGrid = surface.weights;
    const rowU = (jv: number): { pts: Point[]; w: number[] } => {
      const pts: Point[] = new Array(nU);
      const w: number[] = new Array(nU);
      for (let i = 0; i < nU; i++) {
        pts[i] = surface.controlPoints[i][jv];
        w[i] = wGrid?.[i]?.[jv] ?? 1;
      }
      return { pts, w };
    };
    const colV = (iu: number): { pts: Point[]; w: number[] } => {
      const pts: Point[] = new Array(nV);
      const w: number[] = new Array(nV);
      for (let j = 0; j < nV; j++) {
        pts[j] = surface.controlPoints[iu][j];
        w[j] = wGrid?.[iu]?.[j] ?? 1;
      }
      return { pts, w };
    };
    const b0 = rowU(0);
    const b1 = colV(nU - 1);
    const b2 = rowU(nV - 1);
    const b3 = colV(0);
    const raw: Curve[] = [
      makeExactIsoCurve(`${prefix}_e0`, surface.degreeU, surface.knotsU, b0.pts, b0.w, false),
      makeExactIsoCurve(`${prefix}_e1`, surface.degreeV, surface.knotsV, b1.pts, b1.w, false),
      makeExactIsoCurve(`${prefix}_e2`, surface.degreeU, surface.knotsU, b2.pts, b2.w, true),
      makeExactIsoCurve(`${prefix}_e3`, surface.degreeV, surface.knotsV, b3.pts, b3.w, true),
    ];
    const out: Curve[] = [];
    for (const c of raw) {
      if (!isDegenerateCurve(c, tol)) out.push(c);
    }
    if (out.length >= 1) return out;
  }

  const dom = surfaceDomain(surface);
  const [u0, u1] = dom.u;
  const [v0, v1] = dom.v;
  const steps = Math.max(1, surface.degreeU > 1 || surface.degreeV > 1 ? 8 : 1);
  const uvRing: [number, number][] = [];
  for (let i = 0; i < steps; i++) uvRing.push([u0 + ((u1 - u0) * i) / steps, v0]);
  for (let i = 0; i < steps; i++) uvRing.push([u1, v0 + ((v1 - v0) * i) / steps]);
  for (let i = 0; i < steps; i++) uvRing.push([u1 - ((u1 - u0) * i) / steps, v1]);
  for (let i = 0; i < steps; i++) uvRing.push([u0, v1 - ((v1 - v0) * i) / steps]);
  return buildTrimLoopCurvesFromUv(surface, uvRing, prefix, tol);
}

function flipFaceInputOrientation(f: BrepFaceInput): BrepFaceInput {
  return {
    ...f,
    sense: f.sense === 'forward' ? 'reversed' : 'forward',
    loops: f.loops.map(lp => ({
      ...lp,
      uses: [...lp.uses].reverse().map(u => ({
        ...u,
        sense: u.sense === 'forward' ? 'reversed' : 'forward',
      })),
    })),
  };
}

function initialFaceSenseForOuterLoop(
  surface: Surface,
  outer: BrepLoopInput,
  edgeById: ReadonlyMap<string, { readonly id: string; readonly curve: Curve; readonly vertices: readonly [string, string] }>,
): 'forward' | 'reversed' {
  const uses: { readonly curve: Curve; readonly sense: 'forward' | 'reversed' }[] = [];
  for (const u of outer.uses) {
    const e = edgeById.get(u.edge);
    if (!e) return 'forward';
    uses.push({ curve: e.curve, sense: u.sense });
  }
  const area = loopVectorArea(uses);
  const normal = surfaceNormalAtCentre(surface);
  if (len(area) > 1e-9 && len(normal) > 1e-12 && dot(area, normal) < 0) {
    return 'reversed';
  }
  return 'forward';
}

function orientComponentMobius(compFaces: readonly BrepFaceInput[]): BrepFaceInput[] {
  if (compFaces.length <= 1) return [...compFaces];
  const edgeUses = new Map<string, { faceIdx: number; sense: 'forward' | 'reversed' }[]>();
  for (let fi = 0; fi < compFaces.length; fi++) {
    for (const lp of compFaces[fi].loops) {
      for (const u of lp.uses) {
        const list = edgeUses.get(u.edge);
        if (list) list.push({ faceIdx: fi, sense: u.sense });
        else edgeUses.set(u.edge, [{ faceIdx: fi, sense: u.sense }]);
      }
    }
  }
  const adj: { neighbor: number; sameSense: boolean }[][] = Array.from({ length: compFaces.length }, () => []);
  for (const list of edgeUses.values()) {
    if (list.length !== 2) continue;
    const [a, b] = list;
    if (a.faceIdx === b.faceIdx) continue;
    const sameSense = a.sense === b.sense;
    adj[a.faceIdx].push({ neighbor: b.faceIdx, sameSense });
    adj[b.faceIdx].push({ neighbor: a.faceIdx, sameSense });
  }
  const assigned = new Int8Array(compFaces.length);
  for (let seed = 0; seed < compFaces.length; seed++) {
    if (assigned[seed] !== 0) continue;
    assigned[seed] = 1;
    const queue = [seed];
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++];
      for (const { neighbor, sameSense } of adj[cur]) {
        const desired = sameSense ? -assigned[cur] : assigned[cur];
        if (assigned[neighbor] === 0) {
          assigned[neighbor] = desired;
          queue.push(neighbor);
        }
      }
    }
  }
  return compFaces.map((f, i) => (assigned[i] === -1 ? flipFaceInputOrientation(f) : f));
}

function computeClosedShellSignedVolume(
  compFaces: readonly BrepFaceInput[],
  vertexById: ReadonlyMap<string, { readonly id: string; readonly point: Point }>,
  edgeById: ReadonlyMap<string, { readonly id: string; readonly curve: Curve; readonly vertices: readonly [string, string] }>,
  shellId: string,
): number | null {
  const usedEdgeIds = new Set<string>();
  const usedVertIds = new Set<string>();
  const compEdges: { id: string; curve: Curve; vertices: [string, string] }[] = [];
  const compVerts: { id: string; point: Point }[] = [];
  for (const f of compFaces) {
    for (const lp of f.loops) {
      for (const u of lp.uses) {
        if (usedEdgeIds.has(u.edge)) continue;
        usedEdgeIds.add(u.edge);
        const e = edgeById.get(u.edge);
        if (!e) return null;
        compEdges.push({ id: e.id, curve: e.curve, vertices: [e.vertices[0], e.vertices[1]] });
        for (const vid of e.vertices) {
          if (!usedVertIds.has(vid)) {
            usedVertIds.add(vid);
            const v = vertexById.get(vid);
            if (!v) return null;
            compVerts.push({ id: v.id, point: v.point });
          }
        }
      }
    }
  }
  try {
    const tmp = buildBrep({
      source: { family: 'iges', id: `${shellId}_orient` },
      vertices: compVerts,
      edges: compEdges,
      bodies: [{
        id: `${shellId}_body`,
        kind: 'solid',
        shells: [{ id: shellId, closed: true, faces: compFaces }],
      }],
    });
    const poly = polyhedralIntegrals(tmp);
    if (poly && Number.isFinite(poly[0]) && Math.abs(poly[0]) > 1e-12) return poly[0];
    const quad = brepQuadratureIntegrals(tmp, 8);
    if (quad && Number.isFinite(quad.integrals[0]) && Math.abs(quad.integrals[0]) > 1e-12) return quad.integrals[0];
    const mesh = tessellateBrep(tmp, { segmentsPerQuarter: 8 });
    const p = mesh.positions;
    const ix = mesh.indices;
    if (p.length >= 3 && ix.length >= 3) {
      const ox = p[0], oy = p[1], oz = p[2];
      let vol6 = 0;
      for (let t = 0; t < ix.length; t += 3) {
        const i0 = ix[t] * 3, i1 = ix[t + 1] * 3, i2 = ix[t + 2] * 3;
        const ax = p[i0] - ox, ay = p[i0 + 1] - oy, az = p[i0 + 2] - oz;
        const bx = p[i1] - ox, by = p[i1 + 1] - oy, bz = p[i1 + 2] - oz;
        const cx = p[i2] - ox, cy = p[i2 + 1] - oy, cz = p[i2 + 2] - oz;
        vol6 += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
      }
      const vol = vol6 / 6;
      if (Number.isFinite(vol) && Math.abs(vol) > 1e-12) return vol;
    }
    return null;
  } catch {
    return null;
  }
}

interface ClosedShellContainmentProxy {
  readonly absVolume: number;
  readonly minX: number; readonly minY: number; readonly minZ: number;
  readonly maxX: number; readonly maxY: number; readonly maxZ: number;
  readonly positions: Float32Array | Float64Array;
  readonly indices: Uint32Array | Int32Array | Uint16Array;
  readonly witnessPoints: readonly Point[];
}

function buildClosedShellContainmentProxy(
  compFaces: readonly BrepFaceInput[],
  vertexById: ReadonlyMap<string, { readonly id: string; readonly point: Point }>,
  edgeById: ReadonlyMap<string, { readonly id: string; readonly curve: Curve; readonly vertices: readonly [string, string] }>,
  shellId: string,
  absVolume: number,
): ClosedShellContainmentProxy | null {
  const usedEdgeIds = new Set<string>();
  const usedVertIds = new Set<string>();
  const compEdges: { id: string; curve: Curve; vertices: [string, string] }[] = [];
  const compVerts: { id: string; point: Point }[] = [];
  for (const f of compFaces) {
    for (const lp of f.loops) {
      for (const u of lp.uses) {
        if (usedEdgeIds.has(u.edge)) continue;
        usedEdgeIds.add(u.edge);
        const e = edgeById.get(u.edge);
        if (!e) return null;
        compEdges.push({ id: e.id, curve: e.curve, vertices: [e.vertices[0], e.vertices[1]] });
        for (const vid of e.vertices) {
          if (!usedVertIds.has(vid)) {
            usedVertIds.add(vid);
            const v = vertexById.get(vid);
            if (!v) return null;
            compVerts.push({ id: v.id, point: v.point });
          }
        }
      }
    }
  }
  try {
    const tmp = buildBrep({
      source: { family: 'iges', id: `${shellId}_contain` },
      vertices: compVerts,
      edges: compEdges,
      bodies: [{
        id: `${shellId}_contain_body`,
        kind: 'solid',
        shells: [{ id: shellId, closed: true, faces: compFaces }],
      }],
    });
    const mesh = tessellateBrep(tmp, { segmentsPerQuarter: 8 });
    const p = mesh.positions;
    const ix = mesh.indices;
    if (p.length < 9 || ix.length < 3) return null;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < p.length; i += 3) {
      if (p[i] < minX) minX = p[i];
      if (p[i] > maxX) maxX = p[i];
      if (p[i + 1] < minY) minY = p[i + 1];
      if (p[i + 1] > maxY) maxY = p[i + 1];
      if (p[i + 2] < minZ) minZ = p[i + 2];
      if (p[i + 2] > maxZ) maxZ = p[i + 2];
    }
    // Sample up to 3 triangle centroids as witness points (avoids shared-vertex boundary coincidences).
    const triCount = Math.floor(ix.length / 3);
    const witnessPoints: Point[] = [];
    const stride = Math.max(1, Math.floor(triCount / 3));
    for (let t = 0; t < triCount && witnessPoints.length < 3; t += stride) {
      const i0 = ix[t * 3] * 3, i1 = ix[t * 3 + 1] * 3, i2 = ix[t * 3 + 2] * 3;
      witnessPoints.push([
        (p[i0] + p[i1] + p[i2]) / 3,
        (p[i0 + 1] + p[i1 + 1] + p[i2 + 1]) / 3,
        (p[i0 + 2] + p[i1 + 2] + p[i2 + 2]) / 3,
      ]);
    }
    return { absVolume, minX, minY, minZ, maxX, maxY, maxZ, positions: p, indices: ix, witnessPoints };
  } catch {
    return null;
  }
}

/** Van Oosterom–Strackee (1983) generalized solid-angle winding number for outward closed triangle mesh. */
function pointInsideOutwardClosedMesh(q: Point, proxy: ClosedShellContainmentProxy): boolean {
  const qx = q[0], qy = q[1], qz = q[2];
  const p = proxy.positions;
  const ix = proxy.indices;
  let totalOmega = 0;
  for (let t = 0; t < ix.length; t += 3) {
    const i0 = ix[t] * 3, i1 = ix[t + 1] * 3, i2 = ix[t + 2] * 3;
    const ax = p[i0] - qx, ay = p[i0 + 1] - qy, az = p[i0 + 2] - qz;
    const bx = p[i1] - qx, by = p[i1 + 1] - qy, bz = p[i1 + 2] - qz;
    const cx = p[i2] - qx, cy = p[i2 + 1] - qy, cz = p[i2 + 2] - qz;
    const la = Math.hypot(ax, ay, az);
    const lb = Math.hypot(bx, by, bz);
    const lc = Math.hypot(cx, cy, cz);
    if (la <= 1e-12 || lb <= 1e-12 || lc <= 1e-12) continue;
    const det = ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
    const ab = ax * bx + ay * by + az * bz;
    const bc = bx * cx + by * cy + bz * cz;
    const ca = cx * ax + cy * ay + cz * az;
    const denom = la * lb * lc + ab * lc + bc * la + ca * lb;
    totalOmega += 2 * Math.atan2(det, denom);
  }
  return totalOmega > 2 * Math.PI;
}

function shellContainsShell(outer: ClosedShellContainmentProxy, inner: ClosedShellContainmentProxy, tol: number): boolean {
  if (!(outer.absVolume > inner.absVolume * (1 + 1e-6))) return false;
  if (
    inner.minX < outer.minX - tol || inner.maxX > outer.maxX + tol ||
    inner.minY < outer.minY - tol || inner.maxY > outer.maxY + tol ||
    inner.minZ < outer.minZ - tol || inner.maxZ > outer.maxZ + tol
  ) {
    return false;
  }
  let insideHits = 0;
  for (const w of inner.witnessPoints) {
    if (pointInsideOutwardClosedMesh(w, outer)) insideHits++;
  }
  return insideHits * 2 > inner.witnessPoints.length;
}

/**
 * Import an ASCII IGES 5.3 file (including Type 124 chained transforms, Type 142 curves on
 * parametric surface, Type 144 trimmed parametric surfaces with outer/inner hole loops, Type 186
 * MSBO faces, and untrimmed surfaces) directly into a sewn `Brep` sheet validated by `checkBrep`.
 *
 * Emits a structured `IGES_TRIMMED_SURFACE_UNSUPPORTED` diagnostic with `recoveryHint` when a
 * Type 144 trimmed surface references exotic boundary curve types that cannot be resolved.
 */
export function importGeneralIGESAsBrep(
  source: string,
  options: IGESGeneralImportOptions = {},
): IGESBrepImportResult {
  const iges = importGeneralIGES(source, options);
  const unsupportedTrimWarn = iges.warnings.find(w => w.code === 'IGES_TRIMMED_SURFACE_UNSUPPORTED');
  if (unsupportedTrimWarn) {
    throw igesGeneralError(
      'IGES_TRIMMED_SURFACE_UNSUPPORTED',
      unsupportedTrimWarn.detail,
      {
        diagnosticCode: 'IGES_TRIMMED_SURFACE_UNSUPPORTED',
        recoveryHint: 'Export trimmed surfaces with IGES Type 110/100/102/126 boundary curves or export as STEP AP214/AP242 for exact trimmed B-Rep solids.',
        context: {
          entityType: unsupportedTrimWarn.entityType ?? 144,
          dePointer: unsupportedTrimWarn.dePointer ?? 0,
        },
      },
    );
  }

  const idPrefix = options.idPrefix ?? 'iges';
  const tol = 1e-4;
  const vertices: { id: string; point: Point }[] = [];
  const edges: { id: string; curve: Curve; vertices: [string, string] }[] = [];
  const faces: BrepFaceInput[] = [];
  const edgeUseCount = new Map<string, number>();

  const vertexById = new Map<string, { id: string; point: Point }>();
  const edgeById = new Map<string, { id: string; curve: Curve; vertices: [string, string] }>();
  const usedFaceNames = new Set<string>();
  const uniqueFaceName = (raw: string): string => {
    if (!usedFaceNames.has(raw)) {
      usedFaceNames.add(raw);
      return raw;
    }
    for (let n = 2; ; n++) {
      const candidate = `${raw}#${n}`;
      if (!usedFaceNames.has(candidate)) {
        usedFaceNames.add(candidate);
        return candidate;
      }
    }
  };

  const weldVertex = (pt: Point): string => {
    for (let i = 0; i < vertices.length; i++) {
      if (len(sub(vertices[i].point, pt)) <= tol) return vertices[i].id;
    }
    const vid = `${idPrefix}_v${vertices.length}`;
    const vRec = { id: vid, point: [pt[0], pt[1], pt[2]] as Point };
    vertices.push(vRec);
    vertexById.set(vid, vRec);
    return vid;
  };

  const addOrReuseEdge = (curve: Curve, vStart: string, vEnd: string): { edge: string; sense: 'forward' | 'reversed' } => {
    const [t0, t1] = curveDomain(curve);
    const pMid = evaluateCurve(curve, 0.5 * (t0 + t1));
    for (let i = 0; i < edges.length; i++) {
      const existing = edges[i];
      const [e0, e1] = existing.vertices;
      const forwardMatch = e0 === vStart && e1 === vEnd;
      const reverseMatch = e0 === vEnd && e1 === vStart;
      if (!forwardMatch && !reverseMatch) continue;
      const [et0, et1] = curveDomain(existing.curve);
      const eMid = evaluateCurve(existing.curve, 0.5 * (et0 + et1));
      if (len(sub(pMid, eMid)) <= 5 * tol) {
        edgeUseCount.set(existing.id, (edgeUseCount.get(existing.id) ?? 1) + 1);
        return { edge: existing.id, sense: forwardMatch ? 'forward' : 'reversed' };
      }
    }
    const eid = `${idPrefix}_e${edges.length}`;
    const eRec = { id: eid, curve: { ...curve, id: `${eid}_c` }, vertices: [vStart, vEnd] as [string, string] };
    edges.push(eRec);
    edgeById.set(eid, eRec);
    edgeUseCount.set(eid, 1);
    return { edge: eid, sense: 'forward' };
  };

  const appendLoop = (loopCurves: readonly Curve[], kind: 'outer' | 'inner'): BrepLoopInput | null => {
    const expanded: Curve[] = [];
    for (let i = 0; i < loopCurves.length; i++) {
      const c = loopCurves[i];
      const [t0, t1] = curveDomain(c);
      const p0 = evaluateCurve(c, t0);
      const p1 = evaluateCurve(c, t1);
      if (len(sub(p1, p0)) <= tol) {
        const pMid = evaluateCurve(c, 0.5 * (t0 + t1));
        if (len(sub(pMid, p0)) > tol) {
          const [cL, cR] = splitCurveAtParameterExact(c, 0.5 * (t0 + t1), `${c.id}_a`, `${c.id}_b`);
          expanded.push(cL, cR);
        }
        continue;
      }
      expanded.push(c);
    }
    const uses: { edge: string; sense: 'forward' | 'reversed' }[] = [];
    for (let i = 0; i < expanded.length; i++) {
      const c = expanded[i];
      const [t0, t1] = curveDomain(c);
      const p0 = evaluateCurve(c, t0);
      const p1 = evaluateCurve(c, t1);
      if (len(sub(p1, p0)) <= tol) continue;
      const v0 = weldVertex(p0);
      const v1 = weldVertex(p1);
      if (v0 === v1) continue;
      uses.push(addOrReuseEdge(c, v0, v1));
    }
    return uses.length >= 2 ? { kind, uses } : null;
  };

  const allTrimmed: IGESTrimmedFace[] = [
    ...iges.trimmedFaces,
    ...iges.solids.flatMap(s => s.faces),
  ];

  for (let fi = 0; fi < allTrimmed.length; fi++) {
    const tf = allTrimmed[fi];
    const outerCurves = tf.outerCurves3d.length > 0
      ? tf.outerCurves3d
      : tf.outerLoop
        ? buildTrimLoopCurvesFromUv(tf.surface, tf.outerLoop.uv, `${tf.id}_o`, tol)
        : buildNaturalBoundaryCurves(tf.surface, `${tf.id}_n`, tol);

    const outer = appendLoop(outerCurves, 'outer');
    if (!outer) {
      throw igesGeneralError(
        'IGES_TRIMMED_SURFACE_UNSUPPORTED',
        `Trimmed surface ${tf.id} (DE ${tf.dePointer}) could not produce a valid closed outer boundary loop.`,
        {
          diagnosticCode: 'IGES_TRIMMED_SURFACE_UNSUPPORTED',
          entityIds: [tf.id],
          recoveryHint: 'Export trimmed surfaces with valid closed Type 142/144 boundary curves or use STEP AP214/AP242.',
          context: { dePointer: tf.dePointer },
        },
      );
    }

    const loops: BrepLoopInput[] = [outer];
    const holeCount = Math.max(tf.innerLoops.length, tf.innerCurves3d.length);
    for (let hi = 0; hi < holeCount; hi++) {
      const h3d = tf.innerCurves3d[hi];
      const hUv = tf.innerLoops[hi];
      const holeCurves = h3d && h3d.length > 0
        ? h3d
        : hUv
          ? buildTrimLoopCurvesFromUv(tf.surface, hUv.uv, `${tf.id}_h${hi}`, tol)
          : [];
      const inner = appendLoop(holeCurves, 'inner');
      if (inner) loops.push(inner);
    }

    const faceSurf = { ...tf.surface, id: `${idPrefix}_s${faces.length}` };
    faces.push({
      id: `${idPrefix}_f${faces.length}`,
      name: uniqueFaceName(tf.label || tf.id),
      surface: faceSurf,
      sense: initialFaceSenseForOuterLoop(faceSurf, outer, edgeById),
      loops,
    });
  }

  for (let si = 0; si < iges.surfaces.length; si++) {
    const surf = iges.surfaces[si];
    const outer = appendLoop(buildNaturalBoundaryCurves(surf, `${idPrefix}_u${si}`, tol), 'outer');
    if (!outer) continue;
    const faceSurf = { ...surf, id: `${idPrefix}_s${faces.length}` };
    faces.push({
      id: `${idPrefix}_f${faces.length}`,
      name: uniqueFaceName(iges.surfaceLabels[surf.id] || surf.id),
      surface: faceSurf,
      sense: initialFaceSenseForOuterLoop(faceSurf, outer, edgeById),
      loops: [outer],
    });
  }

  if (faces.length === 0) {
    throw igesGeneralError(
      'IGES_TRIMMED_SURFACE_UNSUPPORTED',
      'IGES file contains no importable surfaces or trimmed faces to build a B-Rep sheet.',
      {
        diagnosticCode: 'IGES_TRIMMED_SURFACE_UNSUPPORTED',
        recoveryHint: 'Provide an IGES file with Type 128/108/118/120/122/190/192/144 surface entities or export as STEP AP214/AP242.',
      },
    );
  }

  const sewnEdgeCount = [...edgeUseCount.values()].filter(n => n >= 2).length;
  const edgeToFaces = new Map<string, number[]>();
  for (let fi = 0; fi < faces.length; fi++) {
    for (const lp of faces[fi].loops) {
      for (const u of lp.uses) {
        const list = edgeToFaces.get(u.edge);
        if (list) list.push(fi);
        else edgeToFaces.set(u.edge, [fi]);
      }
    }
  }
  const visited = new Uint8Array(faces.length);
  const shells: { id: string; closed: boolean; faces: BrepFaceInput[]; absVolume: number }[] = [];
  for (let start = 0; start < faces.length; start++) {
    if (visited[start]) continue;
    const queue = [start];
    visited[start] = 1;
    const compIndices: number[] = [];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      compIndices.push(cur);
      for (const lp of faces[cur].loops) {
        for (const u of lp.uses) {
          const adj = edgeToFaces.get(u.edge);
          if (!adj) continue;
          for (const next of adj) {
            if (!visited[next]) {
              visited[next] = 1;
              queue.push(next);
            }
          }
        }
      }
    }
    compIndices.sort((a, b) => a - b);
    const compFaces = compIndices.map(i => faces[i]);
    // Step A: Möbius coedge orientation propagation across 2-manifold shared edges (#4990).
    let orientedFaces = orientComponentMobius(compFaces);
    const compEdgeSenses = new Map<string, { fwd: number; rev: number }>();
    for (const f of orientedFaces) {
      for (const lp of f.loops) {
        for (const u of lp.uses) {
          const rec = compEdgeSenses.get(u.edge) ?? { fwd: 0, rev: 0 };
          if (u.sense === 'forward') rec.fwd++;
          else rec.rev++;
          compEdgeSenses.set(u.edge, rec);
        }
      }
    }
    const compClosed = orientedFaces.length >= 2
      && compEdgeSenses.size > 0
      && [...compEdgeSenses.values()].every(r => r.fwd === 1 && r.rev === 1);
    // Step B: Canonical positive-volume outward orientation for closed shells (#4990, #5193).
    let absVolume = 0;
    if (compClosed) {
      const signedVol = computeClosedShellSignedVolume(
        orientedFaces,
        vertexById,
        edgeById,
        `${idPrefix}_shell_${shells.length}`,
      );
      if (signedVol !== null) {
        absVolume = Math.abs(signedVol);
        if (signedVol < 0) {
          orientedFaces = orientedFaces.map(flipFaceInputOrientation);
        }
      }
    }
    shells.push({
      id: `${idPrefix}_shell`,
      closed: compClosed,
      faces: orientedFaces,
      absVolume,
    });
  }
  if (shells.length > 1) {
    for (let si = 0; si < shells.length; si++) {
      shells[si].id = `${idPrefix}_shell_${si}`;
    }
  }

  // Step C: Classify multi-shell containment depth so odd-depth void shells are oriented inward
  // (negative signed volume) and attached to their enclosing solid body, while disjoint even-depth
  // closed shells spawn separate solid bodies (#5193).
  const closedIndices: number[] = [];
  const openShells: { id: string; closed: boolean; faces: BrepFaceInput[] }[] = [];
  for (let si = 0; si < shells.length; si++) {
    if (shells[si].closed) closedIndices.push(si);
    else openShells.push({ id: shells[si].id, closed: false, faces: shells[si].faces });
  }

  const bodies: { id: string; kind: 'solid' | 'sheet'; shells: { id: string; closed: boolean; faces: BrepFaceInput[] }[] }[] = [];
  if (closedIndices.length === 1) {
    const sh = shells[closedIndices[0]];
    bodies.push({
      id: `${idPrefix}_body`,
      kind: 'solid',
      shells: [{ id: sh.id, closed: true, faces: sh.faces }],
    });
  } else if (closedIndices.length >= 2) {
    const proxies = new Map<number, ClosedShellContainmentProxy | null>();
    for (const si of closedIndices) {
      proxies.set(
        si,
        buildClosedShellContainmentProxy(shells[si].faces, vertexById, edgeById, shells[si].id, shells[si].absVolume),
      );
    }
    const containers = new Map<number, number[]>();
    for (const si of closedIndices) {
      const pInner = proxies.get(si);
      const enclosing: number[] = [];
      if (pInner) {
        for (const sj of closedIndices) {
          if (sj === si) continue;
          const pOuter = proxies.get(sj);
          if (pOuter && shellContainsShell(pOuter, pInner, tol)) {
            enclosing.push(sj);
          }
        }
      }
      containers.set(si, enclosing);
    }
    const bodyIndexByOuterShell = new Map<number, number>();
    for (const si of closedIndices) {
      const depth = containers.get(si)?.length ?? 0;
      if (depth % 2 === 0) {
        const sh = shells[si];
        bodyIndexByOuterShell.set(si, bodies.length);
        bodies.push({
          id: `${idPrefix}_body`,
          kind: 'solid',
          shells: [{ id: sh.id, closed: true, faces: sh.faces }],
        });
      }
    }
    for (const si of closedIndices) {
      const enclosing = containers.get(si) ?? [];
      if (enclosing.length % 2 === 1) {
        // Immediate enclosing parent is the enclosing shell with smallest volume (depth = current - 1).
        let parentShell = enclosing[0];
        let parentVol = shells[parentShell].absVolume;
        for (let k = 1; k < enclosing.length; k++) {
          const cand = enclosing[k];
          if (shells[cand].absVolume < parentVol) {
            parentShell = cand;
            parentVol = shells[cand].absVolume;
          }
        }
        const sh = shells[si];
        const voidFaces = sh.faces.map(flipFaceInputOrientation);
        const parentBodyIdx = bodyIndexByOuterShell.get(parentShell);
        if (parentBodyIdx !== undefined) {
          bodies[parentBodyIdx].shells.push({ id: sh.id, closed: true, faces: voidFaces });
        } else {
          bodies.push({
            id: `${idPrefix}_body`,
            kind: 'solid',
            shells: [{ id: sh.id, closed: true, faces: sh.faces }],
          });
        }
      }
    }
  }
  if (openShells.length > 0) {
    bodies.push({
      id: `${idPrefix}_body`,
      kind: 'sheet',
      shells: openShells,
    });
  }
  if (bodies.length > 1) {
    for (let bi = 0; bi < bodies.length; bi++) {
      bodies[bi].id = `${idPrefix}_body_${bi}`;
    }
  }
  const brep = buildBrep({
    source: { family: 'iges', id: idPrefix },
    vertices,
    edges,
    bodies,
  });
  const report = checkBrep(brep);
  return {
    brep,
    iges,
    faceCount: faces.length,
    sewnEdgeCount,
    valid: report.valid,
    issues: report.issues,
  };
}
