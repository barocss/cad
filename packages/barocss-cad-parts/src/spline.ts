// Standard Involute (DIN 5480 / ISO 4156 / ANSI B92.1) and Parallel-Sided (ISO 14 / DIN 5462–5464)
// External Spline Shaft and Internal Spline Hub B-Rep Generators (#3863).
//
// Geometry policy:
// - Zero polyline approximations: involute flanks are exact G^1 cubic Hermite B-splines fitted within
//   `profileTolerance` (default 1e-4 * m) via `flankPoles`/`flankDeviation`; tip lands, root lands, and
//   root fillets are exact rational degree-2 NURBS circular arcs; parallel key flanks are exact lines.
// - Every generated B-Rep passes `checkBrep(brep, { strict: true })` and reports exact closed-form
//   analytical cross-sectional area and volume.
// - All hostile / non-finite / undercut / pointed-tip / self-intersecting / thin-wall inputs fail
//   upfront with structured `SplineDiagnosticCode` refusals (`details.source === 'spline'`).
import {
  booleanAnalytic,
  brepMassProperties,
  checkBrep,
  isFrom,
  kernelRefusal,
  lineCurve,
  transformBrep,
  type Brep,
  type Curve,
  type KernelError,
  type Point,
} from '@barocss/cad/plugin';
import {
  arcCurve,
  bezierKnots,
  extrudedProfile,
  flankDeviation,
  flankPoles,
  inv,
  reversed,
} from './gear.js';
import { extrudeSketchBrep, revolveSketchBrep } from './machine-primitives.js';

// ---- Error / Diagnostic Contract ----------------------------------------------------------------------

export type SplineDiagnosticCode =
  | 'INVALID_INPUT'
  | 'SPLINE_DIMENSIONS'
  | 'SPLINE_UNDERCUT'
  | 'SPLINE_POINTED_TIP'
  | 'SPLINE_SELF_INTERSECTION'
  | 'SPLINE_WALL_THIN'
  | 'SPLINE_CATALOG_MISS'
  | 'PROFILE_BUDGET_EXCEEDED';

export const splineError = (code: SplineDiagnosticCode, detail: string): KernelError & { readonly code: SplineDiagnosticCode } =>
  kernelRefusal('spline', code, `[${code}] spline: ${detail}`) as KernelError & { readonly code: SplineDiagnosticCode };

export const isSplineError = (e: unknown): e is KernelError & { readonly code: SplineDiagnosticCode } =>
  isFrom<SplineDiagnosticCode>(e, 'spline');

function fail(code: SplineDiagnosticCode, detail: string): never {
  throw splineError(code, detail);
}

// ---- Standards, Fit Classes & Catalogs ----------------------------------------------------------------

export type InvoluteSplineStandard = 'DIN-5480' | 'ISO-4156' | 'ANSI-B92.1';
export type InvoluteSplinePressureAngle = 30 | 37.5 | 45;
export type SplineFitClass = 'H/e' | 'H/f' | 'H/g' | 'H/h' | 'H/js' | 'sliding' | 'close' | 'press';
export type ParallelSplineSeries = 'light' | 'medium' | 'heavy';

/** Standard-specific nominal addendum/dedendum coefficients (in units of module `m`). */
const INVOLUTE_STANDARD_PROPORTIONS: Readonly<Record<
  InvoluteSplineStandard,
  Readonly<Record<InvoluteSplinePressureAngle, {
    readonly haExt: number;
    readonly hfExt: number;
    readonly haInt: number;
    readonly hfInt: number;
    readonly defaultFilletFactor: number;
  }>>
>> = Object.freeze({
  'DIN-5480': Object.freeze({
    30: Object.freeze({ haExt: 0.45, hfExt: 0.65, haInt: 0.45, hfInt: 0.55, defaultFilletFactor: 0.16 }),
    37.5: Object.freeze({ haExt: 0.45, hfExt: 0.65, haInt: 0.45, hfInt: 0.55, defaultFilletFactor: 0.16 }),
    45: Object.freeze({ haExt: 0.40, hfExt: 0.60, haInt: 0.40, hfInt: 0.50, defaultFilletFactor: 0.14 }),
  }),
  'ISO-4156': Object.freeze({
    30: Object.freeze({ haExt: 0.50, hfExt: 0.75, haInt: 0.50, hfInt: 0.70, defaultFilletFactor: 0.20 }),
    37.5: Object.freeze({ haExt: 0.45, hfExt: 0.70, haInt: 0.45, hfInt: 0.65, defaultFilletFactor: 0.18 }),
    45: Object.freeze({ haExt: 0.40, hfExt: 0.60, haInt: 0.40, hfInt: 0.55, defaultFilletFactor: 0.15 }),
  }),
  'ANSI-B92.1': Object.freeze({
    30: Object.freeze({ haExt: 0.50, hfExt: 0.75, haInt: 0.50, hfInt: 0.70, defaultFilletFactor: 0.20 }),
    37.5: Object.freeze({ haExt: 0.45, hfExt: 0.70, haInt: 0.45, hfInt: 0.65, defaultFilletFactor: 0.18 }),
    45: Object.freeze({ haExt: 0.40, hfExt: 0.60, haInt: 0.40, hfInt: 0.55, defaultFilletFactor: 0.15 }),
  }),
});

/** Default total circumferential backlash factor (fraction of module `m`, split evenly between shaft reduction & hub allowance). */
const FIT_CLASS_BACKLASH_FACTOR: Readonly<Record<SplineFitClass, number>> = Object.freeze({
  'H/e': 0.06,
  'H/f': 0.04,
  'H/g': 0.025,
  'H/h': 0.015,
  'H/js': 0.008,
  sliding: 0.05,
  close: 0.02,
  press: 0.004,
});

export interface Din5480CatalogEntry {
  readonly designation: string;
  readonly standard: 'DIN-5480';
  readonly referenceDiameter: number;
  readonly module: number;
  readonly teeth: number;
  readonly pressureAngle: 30;
  readonly profileShiftCoefficient: number;
}

export const DIN_5480_CATALOG: readonly Din5480CatalogEntry[] = Object.freeze([
  Object.freeze({ designation: 'W20x1.25x14', standard: 'DIN-5480', referenceDiameter: 20, module: 1.25, teeth: 14, pressureAngle: 30, profileShiftCoefficient: 0.45 }),
  Object.freeze({ designation: 'W25x1.25x18', standard: 'DIN-5480', referenceDiameter: 25, module: 1.25, teeth: 18, pressureAngle: 30, profileShiftCoefficient: 0.45 }),
  Object.freeze({ designation: 'W30x2x14', standard: 'DIN-5480', referenceDiameter: 30, module: 2.0, teeth: 14, pressureAngle: 30, profileShiftCoefficient: -0.05 }),
  Object.freeze({ designation: 'W35x2x16', standard: 'DIN-5480', referenceDiameter: 35, module: 2.0, teeth: 16, pressureAngle: 30, profileShiftCoefficient: 0.20 }),
  Object.freeze({ designation: 'W40x2x18', standard: 'DIN-5480', referenceDiameter: 40, module: 2.0, teeth: 18, pressureAngle: 30, profileShiftCoefficient: 0.45 }),
  Object.freeze({ designation: 'W50x2x24', standard: 'DIN-5480', referenceDiameter: 50, module: 2.0, teeth: 24, pressureAngle: 30, profileShiftCoefficient: -0.05 }),
]);

export interface Iso14CatalogEntry {
  readonly designation: string;
  readonly standard: 'ISO-14';
  readonly series: ParallelSplineSeries;
  readonly keys: number;
  readonly minorDiameter: number;
  readonly majorDiameter: number;
  readonly keyWidth: number;
}

/** ISO 14 (DIN 5462 light / DIN 5463 medium / DIN 5464 heavy) standard parallel-sided spline rows (mm). */
export const ISO_14_CATALOG: readonly Iso14CatalogEntry[] = Object.freeze([
  // Light series (ISO 14 / DIN 5462)
  Object.freeze({ designation: '6x23x26', standard: 'ISO-14', series: 'light', keys: 6, minorDiameter: 23, majorDiameter: 26, keyWidth: 6 }),
  Object.freeze({ designation: '6x26x30', standard: 'ISO-14', series: 'light', keys: 6, minorDiameter: 26, majorDiameter: 30, keyWidth: 6 }),
  Object.freeze({ designation: '6x28x32', standard: 'ISO-14', series: 'light', keys: 6, minorDiameter: 28, majorDiameter: 32, keyWidth: 7 }),
  Object.freeze({ designation: '8x32x36', standard: 'ISO-14', series: 'light', keys: 8, minorDiameter: 32, majorDiameter: 36, keyWidth: 6 }),
  Object.freeze({ designation: '8x36x40', standard: 'ISO-14', series: 'light', keys: 8, minorDiameter: 36, majorDiameter: 40, keyWidth: 7 }),
  Object.freeze({ designation: '8x42x46', standard: 'ISO-14', series: 'light', keys: 8, minorDiameter: 42, majorDiameter: 46, keyWidth: 8 }),
  // Medium series (ISO 14 / DIN 5463)
  Object.freeze({ designation: '6x11x14', standard: 'ISO-14', series: 'medium', keys: 6, minorDiameter: 11, majorDiameter: 14, keyWidth: 3 }),
  Object.freeze({ designation: '6x13x16', standard: 'ISO-14', series: 'medium', keys: 6, minorDiameter: 13, majorDiameter: 16, keyWidth: 3.5 }),
  Object.freeze({ designation: '6x16x20', standard: 'ISO-14', series: 'medium', keys: 6, minorDiameter: 16, majorDiameter: 20, keyWidth: 4 }),
  Object.freeze({ designation: '6x18x22', standard: 'ISO-14', series: 'medium', keys: 6, minorDiameter: 18, majorDiameter: 22, keyWidth: 5 }),
  Object.freeze({ designation: '6x21x25', standard: 'ISO-14', series: 'medium', keys: 6, minorDiameter: 21, majorDiameter: 25, keyWidth: 5 }),
  Object.freeze({ designation: '6x23x28', standard: 'ISO-14', series: 'medium', keys: 6, minorDiameter: 23, majorDiameter: 28, keyWidth: 6 }),
  Object.freeze({ designation: '6x26x32', standard: 'ISO-14', series: 'medium', keys: 6, minorDiameter: 26, majorDiameter: 32, keyWidth: 6 }),
  Object.freeze({ designation: '6x28x34', standard: 'ISO-14', series: 'medium', keys: 6, minorDiameter: 28, majorDiameter: 34, keyWidth: 7 }),
  Object.freeze({ designation: '8x32x38', standard: 'ISO-14', series: 'medium', keys: 8, minorDiameter: 32, majorDiameter: 38, keyWidth: 6 }),
  Object.freeze({ designation: '8x36x42', standard: 'ISO-14', series: 'medium', keys: 8, minorDiameter: 36, majorDiameter: 42, keyWidth: 7 }),
  // Heavy series (DIN 5464)
  Object.freeze({ designation: '10x16x20', standard: 'ISO-14', series: 'heavy', keys: 10, minorDiameter: 16, majorDiameter: 20, keyWidth: 2.5 }),
  Object.freeze({ designation: '10x21x26', standard: 'ISO-14', series: 'heavy', keys: 10, minorDiameter: 21, majorDiameter: 26, keyWidth: 3 }),
  Object.freeze({ designation: '10x26x32', standard: 'ISO-14', series: 'heavy', keys: 10, minorDiameter: 26, majorDiameter: 32, keyWidth: 4 }),
  Object.freeze({ designation: '10x32x38', standard: 'ISO-14', series: 'heavy', keys: 10, minorDiameter: 32, majorDiameter: 38, keyWidth: 5 }),
]);

export function lookupDin5480Spline(designation: string): Din5480CatalogEntry {
  const norm = typeof designation === 'string' ? designation.trim().replace(/\s+/g, '').toUpperCase() : '';
  const match = DIN_5480_CATALOG.find(e => e.designation.toUpperCase() === norm || e.designation.slice(1).toUpperCase() === norm);
  if (!match) {
    fail('SPLINE_CATALOG_MISS', `unknown DIN 5480 designation "${String(designation)}". Known: ${DIN_5480_CATALOG.map(e => e.designation).join(', ')}`);
  }
  return match;
}

export function lookupIso14Spline(designation: string): Iso14CatalogEntry {
  const norm = typeof designation === 'string' ? designation.trim().replace(/\s+/g, '').toLowerCase() : '';
  const match = ISO_14_CATALOG.find(e => e.designation.toLowerCase() === norm);
  if (!match) {
    fail('SPLINE_CATALOG_MISS', `unknown ISO 14 designation "${String(designation)}". Known: ${ISO_14_CATALOG.map(e => e.designation).join(', ')}`);
  }
  return match;
}

// ---- Spec & Report Types ------------------------------------------------------------------------------

export interface SplineRunoutSpec {
  /** Length of the cylindrical transition / journal runout after the splined zone (mm, > 0). */
  readonly length: number;
  /** Diameter of the runout cylinder (mm, defaults to root/minor diameter). */
  readonly diameter?: number;
}

export interface InvoluteSplineShaftSpec {
  readonly standard?: InvoluteSplineStandard;
  /** Optional catalog designation (e.g. 'W20x1.25x14') supplying module/teeth/referenceDiameter. */
  readonly designation?: string;
  readonly module?: number;
  readonly teeth?: number;
  readonly pressureAngle?: InvoluteSplinePressureAngle;
  /** DIN 5480 reference diameter d_B (mm). Used to compute profileShiftCoefficient when omitted. */
  readonly referenceDiameter?: number;
  readonly profileShiftCoefficient?: number;
  readonly fitClass?: SplineFitClass;
  /** Explicit circumferential tooth thickness reduction at pitch circle (mm, >= 0). */
  readonly toothThicknessReduction?: number;
  /** Axial splined zone length (mm, > 0). */
  readonly length: number;
  /** Optional concentric hollow shaft bore diameter (mm, < rootDiameter). */
  readonly boreDiameter?: number;
  /** Optional root fillet radius (mm, >= 0, default 0 for sharp corner). */
  readonly rootFilletRadius?: number;
  /** Optional 45° axial end chamfers [start, end] (mm, >= 0). */
  readonly endChamfers?: readonly [number, number];
  /** Optional plain cylindrical runout journal extending past z = length. */
  readonly runout?: SplineRunoutSpec;
  /** Max involute flank chord deviation (mm, default 1e-4 * m). */
  readonly profileTolerance?: number;
}

export interface InvoluteSplineHubSpec {
  readonly standard?: InvoluteSplineStandard;
  readonly designation?: string;
  readonly module?: number;
  readonly teeth?: number;
  readonly pressureAngle?: InvoluteSplinePressureAngle;
  readonly referenceDiameter?: number;
  readonly profileShiftCoefficient?: number;
  readonly fitClass?: SplineFitClass;
  /** Explicit circumferential space width allowance at pitch circle (mm, >= 0). */
  readonly spaceWidthAllowance?: number;
  /** Extra radial clearance added to hub major/minor diameters relative to shaft (mm, >= 0, default 0.08 * m). */
  readonly radialClearance?: number;
  /** Hub axial length (mm, > 0). */
  readonly length: number;
  /** Hub outer cylindrical rim diameter (mm, > rootDiameter + 2 * minimumWall). */
  readonly outerDiameter: number;
  /** Minimum radial wall thickness beyond root circle (mm, default max(1.0, 0.8 * m)). */
  readonly minimumWall?: number;
  readonly profileTolerance?: number;
}

export interface InvoluteSplineDimensions {
  readonly standard: InvoluteSplineStandard;
  readonly kind: 'external-shaft' | 'internal-hub';
  readonly module: number;
  readonly teeth: number;
  readonly pressureAngleDeg: InvoluteSplinePressureAngle;
  readonly profileShiftCoefficient: number;
  readonly pitchDiameter: number;
  readonly baseDiameter: number;
  readonly tipDiameter: number;
  readonly rootDiameter: number;
  readonly circularPitch: number;
  readonly toothThickness: number;
  readonly spaceWidth: number;
  readonly tipToothThickness: number;
  readonly crossSectionAreaMm2: number;
  readonly analyticalVolumeMm3: number;
}

export interface InvoluteSplineReport {
  readonly generator: 'involute-spline-shaft@1' | 'involute-spline-hub@1';
  readonly dimensions: InvoluteSplineDimensions;
  readonly length: number;
  readonly fitClass: SplineFitClass;
  readonly flankPieces: number;
  readonly profileDeviationMm: number;
  readonly profileToleranceMm: number;
  readonly rootFilletRadiusMm: number;
  readonly boreDiameterMm?: number;
  readonly outerDiameterMm?: number;
  readonly runoutLengthMm?: number;
  readonly endChamfersMm?: readonly [number, number];
  readonly manufacturingValidated: false;
}

export interface ParallelSplineShaftSpec {
  /** Optional ISO 14 designation (e.g. '6x23x28', '8x32x36'). */
  readonly designation?: string;
  readonly series?: ParallelSplineSeries;
  readonly keys?: number;
  readonly minorDiameter?: number;
  readonly majorDiameter?: number;
  readonly keyWidth?: number;
  readonly length: number;
  /** Optional tangential circular arc root fillet radius (mm, >= 0, default 0). */
  readonly filletRadius?: number;
  readonly boreDiameter?: number;
  readonly endChamfers?: readonly [number, number];
  readonly runout?: SplineRunoutSpec;
}

export interface ParallelSplineHubSpec {
  readonly designation?: string;
  readonly series?: ParallelSplineSeries;
  readonly keys?: number;
  readonly minorDiameter?: number;
  readonly majorDiameter?: number;
  readonly keyWidth?: number;
  readonly length: number;
  readonly outerDiameter: number;
  /** Total circumferential key-width clearance added to hub slot (mm, >= 0, default 0.08). */
  readonly backlash?: number;
  /** Total diametral radial clearance added to hub major & minor diameters (mm, >= 0, default 0.10). */
  readonly radialClearance?: number;
  readonly filletRadius?: number;
  readonly minimumWall?: number;
}

export interface ParallelSplineDimensions {
  readonly standard: 'ISO-14';
  readonly series: ParallelSplineSeries;
  readonly kind: 'external-shaft' | 'internal-hub';
  readonly keys: number;
  readonly minorDiameter: number;
  readonly majorDiameter: number;
  readonly keyWidth: number;
  readonly filletRadius: number;
  readonly crossSectionAreaMm2: number;
  readonly analyticalVolumeMm3: number;
}

export interface ParallelSplineReport {
  readonly generator: 'parallel-spline-shaft@1' | 'parallel-spline-hub@1';
  readonly dimensions: ParallelSplineDimensions;
  readonly length: number;
  readonly boreDiameterMm?: number;
  readonly outerDiameterMm?: number;
  readonly backlashMm?: number;
  readonly radialClearanceMm?: number;
  readonly runoutLengthMm?: number;
  readonly endChamfersMm?: readonly [number, number];
  readonly manufacturingValidated: false;
}

export interface SplinePairClearanceReport {
  readonly compatible: boolean;
  readonly interferenceFree: boolean;
  readonly radialTipClearanceMm: number;
  readonly radialRootClearanceMm: number;
  readonly circumferentialBacklashMm: number;
  readonly booleanOverlapVolumeMm3?: number;
  readonly issues: readonly string[];
}

// ---- Numeric & Curve Helpers --------------------------------------------------------------------------

const MAX_FLANK_PIECES = 5;
const EPS = 1e-9;

function requirePositiveFinite(v: unknown, label: string, code: SplineDiagnosticCode = 'INVALID_INPUT'): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || !(v > 0)) {
    fail(code, `${label} must be a finite number > 0 (got ${String(v)})`);
  }
  return v;
}

function requireNonNegativeFinite(v: unknown, label: string, fallback: number, code: SplineDiagnosticCode = 'INVALID_INPUT'): number {
  if (v === undefined) return fallback;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
    fail(code, `${label} must be a finite number >= 0 (got ${String(v)})`);
  }
  return v;
}

function requireIntAtLeast(v: unknown, min: number, label: string, code: SplineDiagnosticCode = 'SPLINE_DIMENSIONS'): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min) {
    fail(code, `${label} must be an integer >= ${min} (got ${String(v)})`);
  }
  return v;
}

function resolvePressureAngle(raw: unknown): InvoluteSplinePressureAngle {
  const val = raw ?? 30;
  if (val === 30 || val === 37.5 || val === 45) return val;
  fail('INVALID_INPUT', `pressureAngle must be 30, 37.5, or 45 degrees (got ${String(raw)})`);
}

function resolveStandard(raw: unknown): InvoluteSplineStandard {
  const val = raw ?? 'DIN-5480';
  if (val === 'DIN-5480' || val === 'ISO-4156' || val === 'ANSI-B92.1') return val;
  fail('INVALID_INPUT', `standard must be 'DIN-5480', 'ISO-4156', or 'ANSI-B92.1' (got ${String(raw)})`);
}

function resolveFitClass(raw: unknown): SplineFitClass {
  const val = raw ?? 'H/f';
  if (typeof val === 'string' && Object.hasOwn(FIT_CLASS_BACKLASH_FACTOR, val)) {
    return val as SplineFitClass;
  }
  fail('INVALID_INPUT', `fitClass "${String(raw)}" is not supported (expected one of ${Object.keys(FIT_CLASS_BACKLASH_FACTOR).join(', ')})`);
}

/** Exact rational degree-2 circular arc centered at (cx, cy), radius r, starting at angle a0 with signed sweep. */
function shiftedArcCurve(id: string, cx: number, cy: number, r: number, a0: number, sweep: number): Curve {
  const spans = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-12));
  const dt = sweep / spans;
  const w = Math.cos(Math.abs(dt) / 2);
  const cp: Point[] = [];
  const wt: number[] = [];
  const knots = [0, 0, 0];
  for (let k = 0; k < spans; k++) {
    const t0 = a0 + dt * k;
    const tm = t0 + dt / 2;
    const t1 = t0 + dt;
    if (k === 0) {
      cp.push([cx + r * Math.cos(t0), cy + r * Math.sin(t0), 0]);
      wt.push(1);
    }
    cp.push([cx + (r / w) * Math.cos(tm), cy + (r / w) * Math.sin(tm), 0]);
    wt.push(w);
    cp.push([cx + r * Math.cos(t1), cy + r * Math.sin(t1), 0]);
    wt.push(1);
    if (k < spans - 1) knots.push((k + 1) / spans, (k + 1) / spans);
  }
  knots.push(1, 1, 1);
  return { kind: 'curve', id, degree: 2, knots, controlPoints: cp, weights: wt };
}

function rotateCurveZ(c: Curve, angle: number, newId: string): Curve {
  const co = Math.cos(angle);
  const si = Math.sin(angle);
  return {
    ...c,
    id: newId,
    controlPoints: c.controlPoints.map(p => [co * p[0] - si * p[1], si * p[0] + co * p[1], p[2]] as Point),
  };
}

/** Exact signed Green's theorem area contribution of a straight segment (x0,y0)->(x1,y1). */
const lineSignedArea = (x0: number, y0: number, x1: number, y1: number): number =>
  0.5 * (x0 * y1 - y0 * x1);

/** Exact signed Green's theorem area contribution of a circular arc centered at (cx,cy), radius r, a0 -> a0 + sweep. */
function arcSignedArea(cx: number, cy: number, r: number, a0: number, sweep: number): number {
  const a1 = a0 + sweep;
  return 0.5 * (r * r * sweep + r * cx * (Math.sin(a1) - Math.sin(a0)) - r * cy * (Math.cos(a1) - Math.cos(a0)));
}

/** Build a circular bore hole loop (clockwise, two 180° rational arcs) at radius r. */
function clockwiseCircleHole(id: string, r: number): { name: string; curve: Curve }[] {
  return [
    { name: 'bore#1', curve: arcCurve(`${id}_bore_1`, r, 0, -Math.PI) },
    { name: 'bore#2', curve: arcCurve(`${id}_bore_2`, r, -Math.PI, -Math.PI) },
  ];
}

/** Build a circular outer rim loop (counter-clockwise, two 180° rational arcs) at radius r. */
function ccwCircleOuter(id: string, r: number): { name: string; curve: Curve }[] {
  return [
    { name: 'rim#1', curve: arcCurve(`${id}_rim_1`, r, 0, Math.PI) },
    { name: 'rim#2', curve: arcCurve(`${id}_rim_2`, r, Math.PI, Math.PI) },
  ];
}

// Exact 16-point Gauss-Legendre symmetric nodes/weights on [-1, 1] for analytic Fubini end-chamfer volume integration.
const GL16_HALF_NODES: readonly number[] = [
  0.09501250983763744, 0.2816035507792589, 0.4580167776572274, 0.6178762444026438,
  0.755404408355003, 0.8656312023878318, 0.9445750230732326, 0.9894009349916499,
];
const GL16_HALF_WEIGHTS: readonly number[] = [
  0.1894506104550685, 0.18260341504492358, 0.16915651939500254, 0.14959598881657674,
  0.12462897125553388, 0.09515851168249279, 0.062253523938647894, 0.027152459411754096,
];

/**
 * Exact analytic volume removed by a 45° conical end chamfer `c` at outer radius `outerRadius`:
 *   V_removed(c) = ∫_{R-c}^{R} (A(R) - A(r)) dr = ∫_{R-c}^{R} (r - (R - c)) * A'(r) dr
 * integrated piecewise across smooth radial intervals with 16-point Gauss-Legendre quadrature.
 */
function computeEndChamferVolumeRemoved(
  outerRadius: number,
  chamfer: number,
  areaDerivativeAtRadius: (r: number) => number,
  breakpoints: readonly number[],
): number {
  if (!(chamfer > 0)) return 0;
  const r0 = outerRadius - chamfer;
  const splits = [r0, ...breakpoints.filter(bp => bp > r0 + 1e-9 && bp < outerRadius - 1e-9), outerRadius]
    .sort((a, b) => a - b);
  let total = 0;
  for (let i = 0; i < splits.length - 1; i++) {
    const a = splits[i];
    const b = splits[i + 1];
    if (!(b - a > 1e-12)) continue;
    const mid = 0.5 * (a + b);
    const half = 0.5 * (b - a);
    let sub = 0;
    for (let k = 0; k < GL16_HALF_NODES.length; k++) {
      const dx = half * GL16_HALF_NODES[k];
      const w = GL16_HALF_WEIGHTS[k];
      const rp = mid + dx;
      const rm = mid - dx;
      sub += w * ((rp - r0) * areaDerivativeAtRadius(rp) + (rm - r0) * areaDerivativeAtRadius(rm));
    }
    total += half * sub;
  }
  return total;
}

/** Apply optional 45° axial end chamfers by intersecting the shaft with a chamfered envelope cylinder. */
function applyShaftEndChamfers(
  brep: Brep,
  outerRadius: number,
  length: number,
  chamfers: readonly [number, number] | undefined,
  id: string,
  boreDiameter?: number,
): { readonly brep: Brep; readonly c0: number; readonly c1: number } {
  if (!chamfers) return { brep, c0: 0, c1: 0 };
  if (!Array.isArray(chamfers) || chamfers.length !== 2) {
    fail('INVALID_INPUT', 'endChamfers must be a [start, end] pair of non-negative mm values');
  }
  const c0 = requireNonNegativeFinite(chamfers[0], 'endChamfers[0]', 0);
  const c1 = requireNonNegativeFinite(chamfers[1], 'endChamfers[1]', 0);
  if (c0 === 0 && c1 === 0) return { brep, c0: 0, c1: 0 };
  if (c0 + c1 >= length - 1e-4) {
    fail('SPLINE_DIMENSIONS', `endChamfers (${c0} + ${c1} mm) exceed splined length (${length} mm)`);
  }
  if (c0 >= outerRadius - 1e-4 || c1 >= outerRadius - 1e-4) {
    fail('SPLINE_DIMENSIONS', `endChamfers must be smaller than tip radius (${outerRadius.toFixed(4)} mm)`);
  }
  const boreRadius = (boreDiameter ?? 0) / 2;
  if (boreRadius > 0 && (outerRadius - c0 <= boreRadius + 1e-4 || outerRadius - c1 <= boreRadius + 1e-4)) {
    fail(
      'SPLINE_WALL_THIN',
      `endChamfers [${c0}, ${c1}] mm breach hollow bore wall (tip radius ${outerRadius.toFixed(4)} mm, bore radius ${boreRadius.toFixed(4)} mm)`,
    );
  }

  const pad = Math.min(0.5, 0.25 * (length - c0 - c1));
  const R = outerRadius + pad;
  const segs: { kind: 'line'; start: [number, number] }[] = [
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [outerRadius - c0, 0] },
  ];
  if (c0 > 0) segs.push({ kind: 'line', start: [R, c0 + pad] });
  else segs.push({ kind: 'line', start: [R, 0] });
  if (c1 > 0) {
    segs.push({ kind: 'line', start: [R, length - c1 - pad] });
    segs.push({ kind: 'line', start: [outerRadius - c1, length] });
  } else {
    segs.push({ kind: 'line', start: [R, length] });
  }
  segs.push({ kind: 'line', start: [0, length] });

  const env = revolveSketchBrep(
    `${id}_chamfer_env`,
    {
      profile: 'loop',
      segments: segs,
      plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    },
    { origin: [0, 0], direction: 'y' },
    360,
  );
  return {
    brep: booleanAnalytic(brep, env, 'intersection', { id: `${id}_chamfered` }),
    c0,
    c1,
  };
}

/** Rejects endChamfers[1] that would undercut the adjoining runout journal radius (`outerRadius - c1 < runDia / 2`). */
function assertRunoutChamferCompatible(
  outerRadius: number,
  defaultRunDia: number,
  chamfers: readonly [number, number] | undefined,
  runout: SplineRunoutSpec | undefined,
): void {
  if (!chamfers || !runout) return;
  if (!Array.isArray(chamfers) || chamfers.length !== 2) {
    fail('INVALID_INPUT', 'endChamfers must be a [start, end] pair of non-negative mm values');
  }
  if (typeof runout !== 'object' || runout === null) {
    fail('INVALID_INPUT', 'runout must be an object { length, diameter? }');
  }
  const c1 = requireNonNegativeFinite(chamfers[1], 'endChamfers[1]', 0);
  if (c1 <= 0) return;
  const runDia = runout.diameter === undefined
    ? defaultRunDia
    : requirePositiveFinite(runout.diameter, 'runout.diameter', 'SPLINE_DIMENSIONS');
  if (outerRadius - c1 < runDia / 2 - 1e-4) {
    fail(
      'SPLINE_DIMENSIONS',
      `endChamfers[1] (${c1} mm) undercuts runout journal diameter Ø${runDia} mm (chamfered end radius ${(outerRadius - c1).toFixed(4)} mm < runout radius ${(runDia / 2).toFixed(4)} mm)`,
    );
  }
}

/** Attach an optional plain cylindrical shaft runout extending from z = length to z = length + runout.length. */
function attachShaftRunout(
  brep: Brep,
  defaultDiameter: number,
  length: number,
  boreDiameter: number | undefined,
  runout: SplineRunoutSpec | undefined,
  id: string,
): { brep: Brep; runoutLength: number } {
  if (!runout) return { brep, runoutLength: 0 };
  if (typeof runout !== 'object' || runout === null) {
    fail('INVALID_INPUT', 'runout must be an object { length, diameter? }');
  }
  const runLen = requirePositiveFinite(runout.length, 'runout.length', 'SPLINE_DIMENSIONS');
  const runDia = runout.diameter === undefined
    ? defaultDiameter
    : requirePositiveFinite(runout.diameter, 'runout.diameter', 'SPLINE_DIMENSIONS');
  if (boreDiameter !== undefined && runDia <= boreDiameter + 1e-3) {
    fail('SPLINE_WALL_THIN', `runout diameter (${runDia} mm) must exceed boreDiameter (${boreDiameter} mm)`);
  }
  const runR = runDia / 2;
  const journal = extrudeSketchBrep(
    `${id}_runout`,
    {
      profile: 'circle',
      center: [0, 0],
      radius: runR,
      ...(boreDiameter !== undefined && boreDiameter > 0
        ? { holes: [[{ kind: 'arc', start: [boreDiameter / 2, 0], center: [0, 0], direction: 'cw' }]] }
        : {}),
      plane: { origin: [0, 0, length], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
    runLen,
  );
  return { brep: booleanAnalytic(brep, journal, 'union', { id: `${id}_with_runout` }), runoutLength: runLen };
}

// ---- 1. Involute Spline Shaft & Hub (DIN 5480 / ISO 4156 / ANSI B92.1) --------------------------------

interface ResolvedInvoluteParams {
  readonly standard: InvoluteSplineStandard;
  readonly m: number;
  readonly z: number;
  readonly alphaDeg: InvoluteSplinePressureAngle;
  readonly alpha: number;
  readonly x: number;
  readonly fitClass: SplineFitClass;
  readonly d: number;
  readonly db: number;
  readonly r: number;
  readonly rb: number;
  readonly p: number;
  readonly tol: number;
  readonly props: (typeof INVOLUTE_STANDARD_PROPORTIONS)['DIN-5480'][30];
}

function resolveInvoluteBaseParams(spec: {
  readonly standard?: InvoluteSplineStandard;
  readonly designation?: string;
  readonly module?: number;
  readonly teeth?: number;
  readonly pressureAngle?: InvoluteSplinePressureAngle;
  readonly referenceDiameter?: number;
  readonly profileShiftCoefficient?: number;
  readonly fitClass?: SplineFitClass;
  readonly profileTolerance?: number;
}): ResolvedInvoluteParams {
  if (!spec || typeof spec !== 'object') fail('INVALID_INPUT', 'spline spec must be an object');
  const catalogRow = spec.designation !== undefined ? lookupDin5480Spline(spec.designation) : null;
  const standard = resolveStandard(spec.standard ?? catalogRow?.standard ?? 'DIN-5480');
  const m = requirePositiveFinite(spec.module ?? catalogRow?.module, 'module', 'SPLINE_DIMENSIONS');
  const z = requireIntAtLeast(spec.teeth ?? catalogRow?.teeth, 6, 'teeth', 'SPLINE_DIMENSIONS');
  if (z > 200) fail('SPLINE_DIMENSIONS', `teeth (${z}) exceeds maximum supported spline count (200)`);
  const alphaDeg = resolvePressureAngle(spec.pressureAngle ?? catalogRow?.pressureAngle ?? 30);
  const alpha = (alphaDeg * Math.PI) / 180;
  const fitClass = resolveFitClass(spec.fitClass);
  const props = INVOLUTE_STANDARD_PROPORTIONS[standard][alphaDeg];

  let x: number;
  if (spec.profileShiftCoefficient !== undefined) {
    if (typeof spec.profileShiftCoefficient !== 'number' || !Number.isFinite(spec.profileShiftCoefficient)) {
      fail('INVALID_INPUT', `profileShiftCoefficient must be a finite number (got ${String(spec.profileShiftCoefficient)})`);
    }
    x = spec.profileShiftCoefficient;
  } else if (spec.referenceDiameter !== undefined) {
    const dB = requirePositiveFinite(spec.referenceDiameter, 'referenceDiameter', 'SPLINE_DIMENSIONS');
    x = (dB - m * (z + 1.1)) / (2 * m);
  } else if (catalogRow) {
    x = catalogRow.profileShiftCoefficient;
  } else {
    x = 0;
  }

  if (x < -0.6 || x > 0.9) {
    fail('SPLINE_UNDERCUT', `profileShiftCoefficient (${x.toFixed(4)}) outside practical involute spline bounds [-0.6, 0.9]`);
  }

  const tol = spec.profileTolerance === undefined
    ? 1e-4 * m
    : requirePositiveFinite(spec.profileTolerance, 'profileTolerance', 'INVALID_INPUT');

  const d = m * z;
  const r = d / 2;
  const db = d * Math.cos(alpha);
  const rb = db / 2;
  const p = Math.PI * m;

  return { standard, m, z, alphaDeg, alpha, x, fitClass, d, db, r, rb, p, tol, props };
}

interface InvoluteRingBuild {
  readonly pieces: { name: string; curve: Curve }[];
  readonly flankPieces: number;
  readonly profileDeviationMm: number;
  readonly areaMm2: number;
  readonly tipToothThickness: number;
  readonly areaDerivativeAtRadius: (r: number) => number;
  readonly radialBreakpoints: readonly number[];
}

/**
 * Build a closed CCW 2D involute tooth-ring profile (used directly as outer loop for external shaft,
 * or reversed as CW inner loop for internal hub space profile).
 */
function buildInvoluteRingPieces(params: {
  readonly id: string;
  readonly z: number;
  readonly m: number;
  readonly rb: number;
  readonly ra: number;
  readonly rf: number;
  readonly psiBase: number;
  readonly tol: number;
  readonly rootFilletRadius: number;
  readonly phaseOffset: number;
  readonly kind: 'external-shaft' | 'internal-hub';
}): InvoluteRingBuild {
  const { id, z, m, rb, ra, rf, psiBase, tol, rootFilletRadius, phaseOffset, kind } = params;
  if (!(ra > rf + EPS)) {
    fail('SPLINE_DIMENSIONS', `tip radius (${ra.toFixed(4)} mm) must exceed root radius (${rf.toFixed(4)} mm)`);
  }
  if (!(ra > rb + EPS)) {
    fail('SPLINE_UNDERCUT', `tip radius (${ra.toFixed(4)} mm) must exceed base radius (${rb.toFixed(4)} mm)`);
  }

  const rStart = Math.max(rb, rf);
  const t0Base = Math.sqrt(Math.max(0, (rStart / rb) ** 2 - 1));
  const t1 = Math.sqrt(Math.max(0, (ra / rb) ** 2 - 1));

  // Verify tooth tip is not pointed and adjacent teeth do not collide at the root.
  const psiStartBase = psiBase - inv(Math.acos(Math.min(1, rb / rStart)));
  const psiTip = psiBase - inv(Math.acos(Math.min(1, rb / ra)));
  const tipToothThickness = 2 * ra * psiTip;
  const step = (2 * Math.PI) / z;

  if (!(psiTip > 1e-4) || tipToothThickness < 0.05 * m) {
    fail(
      'SPLINE_POINTED_TIP',
      `${kind} teeth become pointed at tip diameter ${(2 * ra).toFixed(4)} mm (tip thickness ${tipToothThickness.toFixed(4)} mm)`,
    );
  }
  if (!(step - 2 * psiStartBase > 1e-4)) {
    fail(
      'SPLINE_SELF_INTERSECTION',
      `${kind} neighbouring flanks collide at root (half-space angle ${(step / 2 - psiStartBase).toFixed(6)} rad)`,
    );
  }
  if (rf < rb && (rb - rf) / m > 0.75) {
    fail(
      'SPLINE_UNDERCUT',
      `${kind} root circle (${(2 * rf).toFixed(4)} mm) drops too far below base circle (${(2 * rb).toFixed(4)} mm), causing undercut`,
    );
  }

  // Exact tangent circular root fillet (supports BOTH rf >= rb involute-tangent AND rf < rb radial-stub-tangent).
  const hasRadialStub = rf < rb - EPS;
  const rho = rootFilletRadius;
  let t0 = t0Base;

  type RadialFilletInfo = {
    readonly mode: 'radial';
    readonly cx: number;
    readonly cy: number;
    readonly thetaRoot: number;
    readonly rFlankJoin: number;
    readonly sweep: number;
    readonly filletExtraAreaPerTooth: number;
  };
  type InvoluteFilletInfo = {
    readonly mode: 'involute';
    readonly cxL0: number;
    readonly cyL0: number;
    readonly cxR0: number;
    readonly cyR0: number;
    readonly thetaRoot: number;
    readonly aStartL0: number;
    readonly aStartR0: number;
    readonly sweep: number;
    readonly areaDeltaPerTooth: number;
  };
  let filletInfo: RadialFilletInfo | InvoluteFilletInfo | null = null;

  if (rho > 0) {
    if (hasRadialStub) {
      // Exact circular fillet tangent to radial flank ray (+/-psiStartBase) and root circle rf:
      const cxLoc = Math.sqrt((rf + rho) ** 2 - rho * rho);
      const phiF = Math.atan2(rho, cxLoc);
      if (cxLoc >= rb - 1e-5) {
        fail('SPLINE_DIMENSIONS', `rootFilletRadius (${rho} mm) reaches past base circle (${rb.toFixed(4)} mm)`);
      }
      const thetaRoot = psiStartBase + phiF;
      if (!(step - 2 * thetaRoot > 1e-4)) {
        fail('SPLINE_SELF_INTERSECTION', `rootFilletRadius (${rho} mm) overlaps adjacent tooth fillet in root space`);
      }
      const halfToothFilletArea = 0.5 * cxLoc * rho - 0.5 * rf * rf * phiF - 0.5 * rho * rho * (Math.PI / 2 - phiF);
      filletInfo = {
        mode: 'radial',
        cx: cxLoc,
        cy: rho,
        thetaRoot,
        rFlankJoin: cxLoc,
        sweep: -(Math.PI / 2 - phiF),
        filletExtraAreaPerTooth: 2 * halfToothFilletArea,
      };
    } else {
      // Closed-form exact G1 fillet tangent to involute flank P(t_join) AND root circle rf:
      // |C(t)|^2 = rb^2 + (rb*t + rho)^2 = (rf + rho)^2  =>  t_join = (sqrt((rf + rho)^2 - rb^2) - rho) / rb
      const tJoin = (Math.sqrt((rf + rho) ** 2 - rb * rb) - rho) / rb;
      if (!(tJoin > t0Base + 1e-7) || !(tJoin < t1 - 1e-4)) {
        fail('SPLINE_DIMENSIONS', `rootFilletRadius (${rho} mm) does not fit on the active involute flank`);
      }
      t0 = tJoin;
      // On left (CW-side) flank of tooth centered at gam = 0: flank is involute rotated by -psiBase.
      // In unturned frame: P = rb*(cos t + t sin t, sin t - t cos t), outward-to-space normal N = (sin t, -cos t),
      // so C_unturned = (rb*cos t + (rb*t + rho)*sin t, rb*sin t - (rb*t + rho)*cos t).
      const ct = Math.cos(tJoin);
      const st = Math.sin(tJoin);
      const uLen = rb * tJoin + rho;
      const cxUnt = rb * ct + uLen * st;
      const cyUnt = rb * st - uLen * ct;
      const pxUnt = rb * (ct + tJoin * st);
      const pyUnt = rb * (st - tJoin * ct);

      // Rotate by -psiBase for left (CW-side) fillet at gam = 0:
      const cB = Math.cos(-psiBase);
      const sB = Math.sin(-psiBase);
      const cxL0 = cB * cxUnt - sB * cyUnt;
      const cyL0 = sB * cxUnt + cB * cyUnt;
      const pxL0 = cB * pxUnt - sB * pyUnt;
      const pyL0 = sB * pxUnt + cB * pyUnt;
      const rootAngL0 = Math.atan2(cyL0, cxL0); // negative angle on root circle
      const thetaRoot = -rootAngL0;
      if (!(step - 2 * thetaRoot > 1e-4)) {
        fail('SPLINE_SELF_INTERSECTION', `rootFilletRadius (${rho} mm) overlaps adjacent tooth fillet in root space`);
      }
      const rxL0 = rf * Math.cos(rootAngL0);
      const ryL0 = rf * Math.sin(rootAngL0);
      const aStartL0 = Math.atan2(ryL0 - cyL0, rxL0 - cxL0);
      const aEndL0 = Math.atan2(pyL0 - cyL0, pxL0 - cxL0);
      let sweep = aEndL0 - aStartL0;
      while (sweep > 0) sweep -= 2 * Math.PI;
      while (sweep <= -2 * Math.PI) sweep += 2 * Math.PI;

      // Mirror across X-axis for right (CCW-side) fillet at gam = 0 (starts at flank join, ends at root circle):
      const cxR0 = cxL0;
      const cyR0 = -cyL0;
      const aStartR0 = Math.atan2(-pyL0 - cyR0, pxL0 - cxR0);

      // Exact Green's theorem area difference per tooth (replacing root arc [psiStartBase..thetaRoot] + involute [t0Base..tJoin] with 2 fillet arcs):
      const areaReplaced =
        rf * rf * (thetaRoot - psiStartBase)
        + ((rb * rb) / 3) * (tJoin * tJoin * tJoin - t0Base * t0Base * t0Base);
      const areaAdded =
        arcSignedArea(cxL0, cyL0, rho, aStartL0, sweep)
        + arcSignedArea(cxR0, cyR0, rho, aStartR0, sweep);
      filletInfo = {
        mode: 'involute',
        cxL0,
        cyL0,
        cxR0,
        cyR0,
        thetaRoot,
        aStartL0,
        aStartR0,
        sweep,
        areaDeltaPerTooth: areaAdded - areaReplaced,
      };
    }
  }

  // Fit exact cubic Hermite B-spline flank over [t0, t1] within `tol`.
  let N = 1;
  let dev = flankDeviation(rb, t0, t1, 1);
  while (dev > tol && N < MAX_FLANK_PIECES) {
    dev = flankDeviation(rb, t0, t1, ++N);
  }
  if (dev > tol) {
    fail(
      'PROFILE_BUDGET_EXCEEDED',
      `involute spline flank within ${tol} mm needs > ${MAX_FLANK_PIECES} cubic pieces (${MAX_FLANK_PIECES} yields ${dev.toExponential(2)} mm)`,
    );
  }

  const knots = bezierKnots(N);
  const weights = Array(3 * N + 1).fill(1);
  const pieces: { name: string; curve: Curve }[] = [];

  for (let k = 0; k < z; k++) {
    const gam = phaseOffset + step * k;
    const n = k + 1;
    const L = flankPoles(rb, t0, t1, N, gam - psiBase, false);
    const R = flankPoles(rb, t0, t1, N, gam + psiBase, true);

    if (hasRadialStub) {
      if (filletInfo && filletInfo.mode === 'radial') {
        const phiRotL = gam - psiStartBase;
        const cL = Math.cos(phiRotL);
        const sL = Math.sin(phiRotL);
        const fcxL = cL * filletInfo.cx - sL * (-filletInfo.cy);
        const fcyL = sL * filletInfo.cx + cL * (-filletInfo.cy);
        const aStartL = Math.atan2(rf * Math.sin(gam - filletInfo.thetaRoot) - fcyL, rf * Math.cos(gam - filletInfo.thetaRoot) - fcxL);
        pieces.push({
          name: `filletL#${n}`,
          curve: shiftedArcCurve(`${id}_fl_${n}`, fcxL, fcyL, rho, aStartL, filletInfo.sweep),
        });
        const joinL: Point = [filletInfo.rFlankJoin * cL, filletInfo.rFlankJoin * sL, 0];
        pieces.push({ name: `rootL#${n}`, curve: lineCurve(`${id}_rl_${n}`, joinL, L[0]) });
      } else {
        const rootL: Point = [rf * Math.cos(gam - psiStartBase), rf * Math.sin(gam - psiStartBase), 0];
        pieces.push({ name: `rootL#${n}`, curve: lineCurve(`${id}_rl_${n}`, rootL, L[0]) });
      }
    } else if (filletInfo && filletInfo.mode === 'involute') {
      const baseArcL = shiftedArcCurve(`${id}_fl_${n}`, filletInfo.cxL0, filletInfo.cyL0, rho, filletInfo.aStartL0, filletInfo.sweep);
      pieces.push({
        name: `filletL#${n}`,
        curve: gam === 0 ? baseArcL : rotateCurveZ(baseArcL, gam, `${id}_fl_${n}`),
      });
    }

    pieces.push({
      name: `flankL#${n}`,
      curve: { kind: 'curve', id: `${id}_flkL_${n}`, degree: 3, knots, controlPoints: L, weights },
    });
    pieces.push({
      name: `tip#${n}`,
      curve: arcCurve(`${id}_tip_${n}`, ra, gam - psiTip, 2 * psiTip),
    });
    pieces.push({
      name: `flankR#${n}`,
      curve: reversed({ kind: 'curve', id: `${id}_flkR_${n}`, degree: 3, knots, controlPoints: R, weights }),
    });

    if (hasRadialStub) {
      if (filletInfo && filletInfo.mode === 'radial') {
        const phiRotR = gam + psiStartBase;
        const cR = Math.cos(phiRotR);
        const sR = Math.sin(phiRotR);
        const joinR: Point = [filletInfo.rFlankJoin * cR, filletInfo.rFlankJoin * sR, 0];
        pieces.push({ name: `rootR#${n}`, curve: lineCurve(`${id}_rr_${n}`, R[0], joinR) });
        const fcxR = cR * filletInfo.cx - sR * filletInfo.cy;
        const fcyR = sR * filletInfo.cx + cR * filletInfo.cy;
        const aStartR = Math.atan2(joinR[1] - fcyR, joinR[0] - fcxR);
        pieces.push({
          name: `filletR#${n}`,
          curve: shiftedArcCurve(`${id}_fr_${n}`, fcxR, fcyR, rho, aStartR, filletInfo.sweep),
        });
      } else {
        const rootR: Point = [rf * Math.cos(gam + psiStartBase), rf * Math.sin(gam + psiStartBase), 0];
        pieces.push({ name: `rootR#${n}`, curve: lineCurve(`${id}_rr_${n}`, R[0], rootR) });
      }
    } else if (filletInfo && filletInfo.mode === 'involute') {
      const baseArcR = shiftedArcCurve(`${id}_fr_${n}`, filletInfo.cxR0, filletInfo.cyR0, rho, filletInfo.aStartR0, filletInfo.sweep);
      pieces.push({
        name: `filletR#${n}`,
        curve: gam === 0 ? baseArcR : rotateCurveZ(baseArcR, gam, `${id}_fr_${n}`),
      });
    }

    const rootArcHalf = filletInfo ? filletInfo.thetaRoot : psiStartBase;
    pieces.push({
      name: `root#${n}`,
      curve: arcCurve(`${id}_root_${n}`, rf, gam + rootArcHalf, step - 2 * rootArcHalf),
    });
  }

  // Exact closed-form cross-sectional area of the toothed region (exact to < 1e-12):
  const baseArea = z * (ra * ra * psiTip + rf * rf * (Math.PI / z - psiStartBase) + ((rb * rb) / 3) * (t1 * t1 * t1 - t0Base * t0Base * t0Base));
  const areaMm2 = baseArea + (
    filletInfo
      ? z * (filletInfo.mode === 'radial' ? filletInfo.filletExtraAreaPerTooth : filletInfo.areaDeltaPerTooth)
      : 0
  );

  const filletJoinRadius = filletInfo
    ? (filletInfo.mode === 'radial' ? filletInfo.rFlankJoin : rb * Math.sqrt(1 + t0 * t0))
    : rf;
  const filletCenterDist = rf + rho;
  const areaDerivativeAtRadius = (r: number): number => {
    if (r <= rf) return 2 * Math.PI * r;
    if (filletInfo && r < filletJoinRadius) {
      const cosD = Math.max(-1, Math.min(1, (filletCenterDist * filletCenterDist + r * r - rho * rho) / (2 * filletCenterDist * r)));
      const psi = filletInfo.thetaRoot - Math.acos(cosD);
      return 2 * z * r * psi;
    }
    if (r < rb) return 2 * z * r * psiStartBase;
    const alphaR = Math.acos(Math.max(-1, Math.min(1, rb / r)));
    const psi = Math.max(0, psiBase - inv(alphaR));
    return 2 * z * r * psi;
  };
  const radialBreakpoints: number[] = [rf];
  if (filletInfo && filletJoinRadius > rf) radialBreakpoints.push(filletJoinRadius);
  if (rb > rf && rb < ra) radialBreakpoints.push(rb);

  return {
    pieces,
    flankPieces: N,
    profileDeviationMm: dev,
    areaMm2,
    tipToothThickness,
    areaDerivativeAtRadius,
    radialBreakpoints,
  };
}

/** Generate a watertight external involute spline shaft B-Rep (DIN 5480 / ISO 4156 / ANSI B92.1). */
export function involuteSplineShaft(
  spec: InvoluteSplineShaftSpec,
  options: { readonly id?: string } = {},
): { readonly brep: Brep; readonly report: InvoluteSplineReport } {
  const id = options.id ?? 'involute_spline_shaft';
  const base = resolveInvoluteBaseParams(spec);
  const length = requirePositiveFinite(spec.length, 'length', 'SPLINE_DIMENSIONS');
  const rootFilletRadius = requireNonNegativeFinite(spec.rootFilletRadius, 'rootFilletRadius', 0, 'SPLINE_DIMENSIONS');
  const defaultBacklash = FIT_CLASS_BACKLASH_FACTOR[base.fitClass] * base.m;
  const toothReduction = requireNonNegativeFinite(spec.toothThicknessReduction, 'toothThicknessReduction', defaultBacklash / 2, 'SPLINE_DIMENSIONS');

  const ra = base.r + base.m * (base.props.haExt + base.x);
  const rf = base.r - base.m * (base.props.hfExt - base.x);
  if (!(rf > 0)) fail('SPLINE_DIMENSIONS', `external root radius (${rf.toFixed(4)} mm) must be positive`);

  const nominalS = base.m * (Math.PI / 2 + 2 * base.x * Math.tan(base.alpha));
  const s = nominalS - toothReduction;
  if (!(s > 0.1 * base.m)) {
    fail('SPLINE_DIMENSIONS', `tooth thickness (${s.toFixed(4)} mm) collapsed due to excessive reduction (${toothReduction} mm)`);
  }
  const e = base.p - s;
  const psiBase = s / base.d + inv(base.alpha);

  let boreDiameter: number | undefined;
  let borePieces: { name: string; curve: Curve }[] = [];
  if (spec.boreDiameter !== undefined && spec.boreDiameter !== 0) {
    boreDiameter = requirePositiveFinite(spec.boreDiameter, 'boreDiameter', 'SPLINE_DIMENSIONS');
    if (boreDiameter >= 2 * rf - 0.5) {
      fail('SPLINE_WALL_THIN', `boreDiameter (${boreDiameter} mm) leaves insufficient wall beneath root diameter ${(2 * rf).toFixed(4)} mm`);
    }
    borePieces = clockwiseCircleHole(id, boreDiameter / 2);
  }

  const ring = buildInvoluteRingPieces({
    id,
    z: base.z,
    m: base.m,
    rb: base.rb,
    ra,
    rf,
    psiBase,
    tol: base.tol,
    rootFilletRadius,
    phaseOffset: 0,
    kind: 'external-shaft',
  });

  assertRunoutChamferCompatible(ra, 2 * rf, spec.endChamfers, spec.runout);
  let brep = extrudedProfile(id, 'involute-spline-shaft', ring.pieces, borePieces, length, ra + base.m);
  let chamferVolRemoved = 0;
  if (spec.endChamfers) {
    const chamfered = applyShaftEndChamfers(brep, ra, length, spec.endChamfers, id, boreDiameter);
    brep = chamfered.brep;
    chamferVolRemoved =
      computeEndChamferVolumeRemoved(ra, chamfered.c0, ring.areaDerivativeAtRadius, ring.radialBreakpoints)
      + computeEndChamferVolumeRemoved(ra, chamfered.c1, ring.areaDerivativeAtRadius, ring.radialBreakpoints);
  }
  let runoutLength = 0;
  if (spec.runout) {
    const attached = attachShaftRunout(brep, 2 * rf, length, boreDiameter, spec.runout, id);
    brep = attached.brep;
    runoutLength = attached.runoutLength;
  }

  const boreArea = boreDiameter ? Math.PI * (boreDiameter / 2) ** 2 : 0;
  const crossSectionAreaMm2 = ring.areaMm2 - boreArea;
  const runoutArea = spec.runout
    ? Math.PI * (((spec.runout.diameter ?? 2 * rf) / 2) ** 2) - boreArea
    : 0;
  const analyticalVolumeMm3 = crossSectionAreaMm2 * length - chamferVolRemoved + runoutArea * runoutLength;

  return {
    brep,
    report: {
      generator: 'involute-spline-shaft@1',
      dimensions: {
        standard: base.standard,
        kind: 'external-shaft',
        module: base.m,
        teeth: base.z,
        pressureAngleDeg: base.alphaDeg,
        profileShiftCoefficient: base.x,
        pitchDiameter: base.d,
        baseDiameter: base.db,
        tipDiameter: 2 * ra,
        rootDiameter: 2 * rf,
        circularPitch: base.p,
        toothThickness: s,
        spaceWidth: e,
        tipToothThickness: ring.tipToothThickness,
        crossSectionAreaMm2,
        analyticalVolumeMm3,
      },
      length,
      fitClass: base.fitClass,
      flankPieces: ring.flankPieces,
      profileDeviationMm: ring.profileDeviationMm,
      profileToleranceMm: base.tol,
      rootFilletRadiusMm: rootFilletRadius,
      ...(boreDiameter !== undefined ? { boreDiameterMm: boreDiameter } : {}),
      ...(runoutLength > 0 ? { runoutLengthMm: runoutLength } : {}),
      ...(spec.endChamfers ? { endChamfersMm: spec.endChamfers } : {}),
      manufacturingValidated: false,
    },
  };
}

/** Generate a watertight internal involute spline hub B-Rep (DIN 5480 / ISO 4156 / ANSI B92.1). */
export function involuteSplineHub(
  spec: InvoluteSplineHubSpec,
  options: { readonly id?: string } = {},
): { readonly brep: Brep; readonly report: InvoluteSplineReport } {
  const id = options.id ?? 'involute_spline_hub';
  const base = resolveInvoluteBaseParams(spec);
  const length = requirePositiveFinite(spec.length, 'length', 'SPLINE_DIMENSIONS');
  const outerDiameter = requirePositiveFinite(spec.outerDiameter, 'outerDiameter', 'SPLINE_DIMENSIONS');
  const minimumWall = requireNonNegativeFinite(spec.minimumWall, 'minimumWall', Math.max(1.0, 0.8 * base.m), 'SPLINE_DIMENSIONS');
  const defaultBacklash = FIT_CLASS_BACKLASH_FACTOR[base.fitClass] * base.m;
  const spaceAllowance = requireNonNegativeFinite(spec.spaceWidthAllowance, 'spaceWidthAllowance', defaultBacklash / 2, 'SPLINE_DIMENSIONS');
  const radialClearance = requireNonNegativeFinite(spec.radialClearance, 'radialClearance', 0.08 * base.m, 'SPLINE_DIMENSIONS');

  // Internal hub cutout is modeled as the exact mating "space spline":
  // Hub major (root) radius = r_f2 > external tip radius r_a1; hub minor (tip) radius = r_a2 > external root radius r_f1.
  const rfHub = base.r + base.m * (base.props.hfInt + base.x) + radialClearance;
  const raHub = base.r - base.m * (base.props.haInt - base.x) + radialClearance;
  if (!(raHub > 0)) fail('SPLINE_DIMENSIONS', `internal minor diameter (${(2 * raHub).toFixed(4)} mm) must be positive`);
  if (outerDiameter / 2 < rfHub + minimumWall - EPS) {
    fail(
      'SPLINE_WALL_THIN',
      `hub outerDiameter (${outerDiameter} mm) leaves wall ${(outerDiameter / 2 - rfHub).toFixed(4)} mm < minimumWall (${minimumWall.toFixed(4)} mm) beyond root diameter ${(2 * rfHub).toFixed(4)} mm`,
    );
  }

  // Space width of internal hub equals nominal shaft tooth thickness + spaceAllowance.
  const nominalSpace = base.m * (Math.PI / 2 + 2 * base.x * Math.tan(base.alpha));
  const eHub = nominalSpace + spaceAllowance;
  const sHub = base.p - eHub;
  if (!(sHub > 0.1 * base.m)) {
    fail('SPLINE_DIMENSIONS', `internal hub tooth thickness (${sHub.toFixed(4)} mm) collapsed due to excessive spaceWidthAllowance`);
  }

  // The cutout polygon has teeth of width `eHub` extending from inner radius `raHub` to outer radius `rfHub`,
  // aligned at phase 0 so the hub's tooth spaces align directly with the external shaft's teeth at angle 0!
  const psiBaseSpace = eHub / base.d + inv(base.alpha);
  const rStart = Math.max(base.rb, raHub);
  const psiSpaceAtTip = psiBaseSpace - inv(Math.acos(Math.min(1, base.rb / rStart)));
  const hubTipToothThickness = 2 * raHub * (Math.PI / base.z - psiSpaceAtTip);
  if (!(hubTipToothThickness >= 0.05 * base.m)) {
    fail(
      'SPLINE_POINTED_TIP',
      `internal hub tip tooth thickness (${hubTipToothThickness.toFixed(4)} mm) collapsed below 0.05·m (${(0.05 * base.m).toFixed(4)} mm)`,
    );
  }
  const spaceRing = buildInvoluteRingPieces({
    id: `${id}_bore`,
    z: base.z,
    m: base.m,
    rb: base.rb,
    ra: rfHub,
    rf: raHub,
    psiBase: psiBaseSpace,
    tol: base.tol,
    rootFilletRadius: 0,
    phaseOffset: 0,
    kind: 'internal-hub',
  });

  // Reverse the CCW space-ring into a CW inner hole loop inside the CCW cylindrical outer rim!
  const holePieces = [...spaceRing.pieces].reverse().map(p => ({ name: `hub_${p.name}`, curve: reversed(p.curve) }));
  const outerR = outerDiameter / 2;
  const outerPieces = ccwCircleOuter(id, outerR);

  const brep = extrudedProfile(id, 'involute-spline-hub', outerPieces, holePieces, length, outerR + base.m);
  const crossSectionAreaMm2 = Math.PI * outerR * outerR - spaceRing.areaMm2;
  const analyticalVolumeMm3 = crossSectionAreaMm2 * length;

  return {
    brep,
    report: {
      generator: 'involute-spline-hub@1',
      dimensions: {
        standard: base.standard,
        kind: 'internal-hub',
        module: base.m,
        teeth: base.z,
        pressureAngleDeg: base.alphaDeg,
        profileShiftCoefficient: base.x,
        pitchDiameter: base.d,
        baseDiameter: base.db,
        tipDiameter: 2 * raHub,
        rootDiameter: 2 * rfHub,
        circularPitch: base.p,
        toothThickness: sHub,
        spaceWidth: eHub,
        tipToothThickness: hubTipToothThickness,
        crossSectionAreaMm2,
        analyticalVolumeMm3,
      },
      length,
      fitClass: base.fitClass,
      flankPieces: spaceRing.flankPieces,
      profileDeviationMm: spaceRing.profileDeviationMm,
      profileToleranceMm: base.tol,
      rootFilletRadiusMm: 0,
      outerDiameterMm: outerDiameter,
      manufacturingValidated: false,
    },
  };
}

// ---- 2. Parallel-Sided Spline Shaft & Hub (ISO 14 / DIN 5462–5464) ------------------------------------

interface ParallelRingBuild {
  readonly pieces: { name: string; curve: Curve }[];
  readonly areaMm2: number;
  readonly areaDerivativeAtRadius: (r: number) => number;
  readonly radialBreakpoints: readonly number[];
}

function buildParallelSplineRingPieces(params: {
  readonly id: string;
  readonly keys: number;
  readonly rMinor: number;
  readonly rMajor: number;
  readonly keyWidth: number;
  readonly filletRadius: number;
}): ParallelRingBuild {
  const { id, keys, rMinor, rMajor, keyWidth, filletRadius } = params;
  const halfB = keyWidth / 2;
  if (!(rMajor > rMinor + EPS)) {
    fail('SPLINE_DIMENSIONS', `majorDiameter (${2 * rMajor} mm) must exceed minorDiameter (${2 * rMinor} mm)`);
  }
  if (!(halfB < rMinor - 1e-4)) {
    fail('SPLINE_DIMENSIONS', `keyWidth (${keyWidth} mm) must be smaller than minorDiameter (${2 * rMinor} mm)`);
  }

  const step = (2 * Math.PI) / keys;
  const thetaTip = Math.asin(halfB / rMajor);
  const thetaRootBare = Math.asin(halfB / rMinor);
  const xTip = Math.sqrt(rMajor * rMajor - halfB * halfB);
  const xRootBare = Math.sqrt(rMinor * rMinor - halfB * halfB);

  if (!(step - 2 * thetaRootBare > 1e-4)) {
    fail('SPLINE_SELF_INTERSECTION', `${keys} keys of width ${keyWidth} mm overlap around minorDiameter ${2 * rMinor} mm`);
  }

  let fillet: {
    readonly cx: number;
    readonly cy: number;
    readonly thetaRoot: number;
    readonly sweep: number;
  } | null = null;

  if (filletRadius > 0) {
    const cy = halfB + filletRadius;
    const sumR = rMinor + filletRadius;
    if (!(cy < sumR - 1e-6)) {
      fail('SPLINE_DIMENSIONS', `filletRadius (${filletRadius} mm) is too large for keyWidth/minorDiameter`);
    }
    const cx = Math.sqrt(sumR * sumR - cy * cy);
    if (!(cx < xTip - 1e-4)) {
      fail('SPLINE_DIMENSIONS', `filletRadius (${filletRadius} mm) reaches past key tip at majorDiameter ${2 * rMajor} mm`);
    }
    const thetaRoot = Math.atan2(cy, cx);
    if (!(step - 2 * thetaRoot > 1e-4)) {
      fail('SPLINE_SELF_INTERSECTION', `filletRadius (${filletRadius} mm) causes adjacent key root fillets to collide`);
    }
    fillet = { cx, cy, thetaRoot, sweep: -(Math.PI / 2 - thetaRoot) };
  }

  const pieces: { name: string; curve: Curve }[] = [];
  let singleKeyArea = 0;

  // Build exact key #0 centered on +X (in CCW order), accumulate exact Green's theorem area, then replicate N times.
  const baseKeyPieces: { suffix: string; curve: Curve }[] = [];
  const xFlankStart = fillet ? fillet.cx : xRootBare;
  const thetaRoot = fillet ? fillet.thetaRoot : thetaRootBare;

  if (fillet) {
    // 1. Lower (CW-side) root fillet: from minor circle at -thetaRoot to lower flank (cx, -halfB)
    const aStartL = Math.PI - fillet.thetaRoot;
    const fcL = shiftedArcCurve(`${id}_fl_0`, fillet.cx, -fillet.cy, filletRadius, aStartL, fillet.sweep);
    baseKeyPieces.push({ suffix: 'filletL', curve: fcL });
    singleKeyArea += arcSignedArea(fillet.cx, -fillet.cy, filletRadius, aStartL, fillet.sweep);
  }

  // 2. Lower straight flank: (xFlankStart, -halfB) -> (xTip, -halfB)
  baseKeyPieces.push({
    suffix: 'flankL',
    curve: lineCurve(`${id}_flkL_0`, [xFlankStart, -halfB, 0], [xTip, -halfB, 0]),
  });
  singleKeyArea += lineSignedArea(xFlankStart, -halfB, xTip, -halfB);

  // 3. Tip arc: radius rMajor, -thetaTip -> +thetaTip (CCW)
  baseKeyPieces.push({
    suffix: 'tip',
    curve: arcCurve(`${id}_tip_0`, rMajor, -thetaTip, 2 * thetaTip),
  });
  singleKeyArea += arcSignedArea(0, 0, rMajor, -thetaTip, 2 * thetaTip);

  // 4. Upper straight flank: (xTip, +halfB) -> (xFlankStart, +halfB)
  baseKeyPieces.push({
    suffix: 'flankR',
    curve: lineCurve(`${id}_flkR_0`, [xTip, halfB, 0], [xFlankStart, halfB, 0]),
  });
  singleKeyArea += lineSignedArea(xTip, halfB, xFlankStart, halfB);

  if (fillet) {
    // 5. Upper (CCW-side) root fillet: from (cx, +halfB) to minor circle at +thetaRoot
    const aStartU = -Math.PI / 2;
    const fcU = shiftedArcCurve(`${id}_fr_0`, fillet.cx, fillet.cy, filletRadius, aStartU, fillet.sweep);
    baseKeyPieces.push({ suffix: 'filletR', curve: fcU });
    singleKeyArea += arcSignedArea(fillet.cx, fillet.cy, filletRadius, aStartU, fillet.sweep);
  }

  // 6. Root circular arc: radius rMinor, +thetaRoot -> step - thetaRoot (CCW)
  const rootSweep = step - 2 * thetaRoot;
  baseKeyPieces.push({
    suffix: 'root',
    curve: arcCurve(`${id}_root_0`, rMinor, thetaRoot, rootSweep),
  });
  singleKeyArea += arcSignedArea(0, 0, rMinor, thetaRoot, rootSweep);

  for (let k = 0; k < keys; k++) {
    const gam = step * k;
    const n = k + 1;
    for (const seg of baseKeyPieces) {
      pieces.push({
        name: `${seg.suffix}#${n}`,
        curve: k === 0 ? seg.curve : rotateCurveZ(seg.curve, gam, `${id}_${seg.suffix}_${n}`),
      });
    }
  }

  const filletJoinRadius = fillet ? Math.hypot(fillet.cx, halfB) : rMinor;
  const filletCenterDist = rMinor + filletRadius;
  const areaDerivativeAtRadius = (r: number): number => {
    if (r <= rMinor) return 2 * Math.PI * r;
    if (fillet && r < filletJoinRadius) {
      const cosD = Math.max(-1, Math.min(1, (filletCenterDist * filletCenterDist + r * r - filletRadius * filletRadius) / (2 * filletCenterDist * r)));
      const psi = fillet.thetaRoot - Math.acos(cosD);
      return 2 * keys * r * psi;
    }
    const psi = Math.asin(Math.max(-1, Math.min(1, halfB / r)));
    return 2 * keys * r * psi;
  };
  const radialBreakpoints: number[] = [rMinor];
  if (fillet && filletJoinRadius > rMinor) radialBreakpoints.push(filletJoinRadius);

  return { pieces, areaMm2: keys * singleKeyArea, areaDerivativeAtRadius, radialBreakpoints };
}

function resolveParallelBaseParams(spec: {
  readonly designation?: string;
  readonly series?: ParallelSplineSeries;
  readonly keys?: number;
  readonly minorDiameter?: number;
  readonly majorDiameter?: number;
  readonly keyWidth?: number;
}): {
  readonly series: ParallelSplineSeries;
  readonly keys: number;
  readonly minorDiameter: number;
  readonly majorDiameter: number;
  readonly keyWidth: number;
} {
  if (!spec || typeof spec !== 'object') fail('INVALID_INPUT', 'parallel spline spec must be an object');
  const row = spec.designation !== undefined ? lookupIso14Spline(spec.designation) : null;
  const series: ParallelSplineSeries = spec.series ?? row?.series ?? 'medium';
  if (series !== 'light' && series !== 'medium' && series !== 'heavy') {
    fail('INVALID_INPUT', `series must be 'light', 'medium', or 'heavy' (got ${String(series)})`);
  }
  const keys = requireIntAtLeast(spec.keys ?? row?.keys, 4, 'keys', 'SPLINE_DIMENSIONS');
  if (keys > 48) fail('SPLINE_DIMENSIONS', `keys (${keys}) exceeds maximum supported parallel spline count (48)`);
  const minorDiameter = requirePositiveFinite(spec.minorDiameter ?? row?.minorDiameter, 'minorDiameter', 'SPLINE_DIMENSIONS');
  const majorDiameter = requirePositiveFinite(spec.majorDiameter ?? row?.majorDiameter, 'majorDiameter', 'SPLINE_DIMENSIONS');
  const keyWidth = requirePositiveFinite(spec.keyWidth ?? row?.keyWidth, 'keyWidth', 'SPLINE_DIMENSIONS');
  return { series, keys, minorDiameter, majorDiameter, keyWidth };
}

/** Generate a watertight external parallel-sided spline shaft B-Rep (ISO 14 / DIN 5462–5464). */
export function parallelSplineShaft(
  spec: ParallelSplineShaftSpec,
  options: { readonly id?: string } = {},
): { readonly brep: Brep; readonly report: ParallelSplineReport } {
  const id = options.id ?? 'parallel_spline_shaft';
  const base = resolveParallelBaseParams(spec);
  const length = requirePositiveFinite(spec.length, 'length', 'SPLINE_DIMENSIONS');
  const filletRadius = requireNonNegativeFinite(spec.filletRadius, 'filletRadius', 0, 'SPLINE_DIMENSIONS');

  let boreDiameter: number | undefined;
  let borePieces: { name: string; curve: Curve }[] = [];
  if (spec.boreDiameter !== undefined && spec.boreDiameter !== 0) {
    boreDiameter = requirePositiveFinite(spec.boreDiameter, 'boreDiameter', 'SPLINE_DIMENSIONS');
    if (boreDiameter >= base.minorDiameter - 0.5) {
      fail('SPLINE_WALL_THIN', `boreDiameter (${boreDiameter} mm) leaves insufficient wall beneath minorDiameter (${base.minorDiameter} mm)`);
    }
    borePieces = clockwiseCircleHole(id, boreDiameter / 2);
  }

  const ring = buildParallelSplineRingPieces({
    id,
    keys: base.keys,
    rMinor: base.minorDiameter / 2,
    rMajor: base.majorDiameter / 2,
    keyWidth: base.keyWidth,
    filletRadius,
  });

  assertRunoutChamferCompatible(base.majorDiameter / 2, base.minorDiameter, spec.endChamfers, spec.runout);
  let brep = extrudedProfile(id, 'parallel-spline-shaft', ring.pieces, borePieces, length, base.majorDiameter / 2 + 2);
  let chamferVolRemoved = 0;
  if (spec.endChamfers) {
    const outerR = base.majorDiameter / 2;
    const chamfered = applyShaftEndChamfers(brep, outerR, length, spec.endChamfers, id, boreDiameter);
    brep = chamfered.brep;
    chamferVolRemoved =
      computeEndChamferVolumeRemoved(outerR, chamfered.c0, ring.areaDerivativeAtRadius, ring.radialBreakpoints)
      + computeEndChamferVolumeRemoved(outerR, chamfered.c1, ring.areaDerivativeAtRadius, ring.radialBreakpoints);
  }
  let runoutLength = 0;
  if (spec.runout) {
    const attached = attachShaftRunout(brep, base.minorDiameter, length, boreDiameter, spec.runout, id);
    brep = attached.brep;
    runoutLength = attached.runoutLength;
  }

  const boreArea = boreDiameter ? Math.PI * (boreDiameter / 2) ** 2 : 0;
  const crossSectionAreaMm2 = ring.areaMm2 - boreArea;
  const runoutArea = spec.runout
    ? Math.PI * (((spec.runout.diameter ?? base.minorDiameter) / 2) ** 2) - boreArea
    : 0;
  const analyticalVolumeMm3 = crossSectionAreaMm2 * length - chamferVolRemoved + runoutArea * runoutLength;

  return {
    brep,
    report: {
      generator: 'parallel-spline-shaft@1',
      dimensions: {
        standard: 'ISO-14',
        series: base.series,
        kind: 'external-shaft',
        keys: base.keys,
        minorDiameter: base.minorDiameter,
        majorDiameter: base.majorDiameter,
        keyWidth: base.keyWidth,
        filletRadius,
        crossSectionAreaMm2,
        analyticalVolumeMm3,
      },
      length,
      ...(boreDiameter !== undefined ? { boreDiameterMm: boreDiameter } : {}),
      ...(runoutLength > 0 ? { runoutLengthMm: runoutLength } : {}),
      ...(spec.endChamfers ? { endChamfersMm: spec.endChamfers } : {}),
      manufacturingValidated: false,
    },
  };
}

/** Generate a watertight internal parallel-sided spline hub B-Rep (ISO 14 / DIN 5462–5464). */
export function parallelSplineHub(
  spec: ParallelSplineHubSpec,
  options: { readonly id?: string } = {},
): { readonly brep: Brep; readonly report: ParallelSplineReport } {
  const id = options.id ?? 'parallel_spline_hub';
  const base = resolveParallelBaseParams(spec);
  const length = requirePositiveFinite(spec.length, 'length', 'SPLINE_DIMENSIONS');
  const outerDiameter = requirePositiveFinite(spec.outerDiameter, 'outerDiameter', 'SPLINE_DIMENSIONS');
  const backlash = requireNonNegativeFinite(spec.backlash, 'backlash', 0.08, 'SPLINE_DIMENSIONS');
  const radialClearance = requireNonNegativeFinite(spec.radialClearance, 'radialClearance', 0.10, 'SPLINE_DIMENSIONS');
  const filletRadius = requireNonNegativeFinite(spec.filletRadius, 'filletRadius', 0, 'SPLINE_DIMENSIONS');
  const minimumWall = requireNonNegativeFinite(spec.minimumWall, 'minimumWall', 1.5, 'SPLINE_DIMENSIONS');

  const dHub = base.minorDiameter + radialClearance;
  const DHub = base.majorDiameter + radialClearance;
  const BHub = base.keyWidth + backlash;

  if (outerDiameter / 2 < DHub / 2 + minimumWall - EPS) {
    fail(
      'SPLINE_WALL_THIN',
      `hub outerDiameter (${outerDiameter} mm) leaves wall ${(outerDiameter / 2 - DHub / 2).toFixed(4)} mm < minimumWall (${minimumWall} mm) beyond hub majorDiameter (${DHub.toFixed(4)} mm)`,
    );
  }

  const spaceRing = buildParallelSplineRingPieces({
    id: `${id}_bore`,
    keys: base.keys,
    rMinor: dHub / 2,
    rMajor: DHub / 2,
    keyWidth: BHub,
    filletRadius,
  });

  const holePieces = [...spaceRing.pieces].reverse().map(p => ({ name: `hub_${p.name}`, curve: reversed(p.curve) }));
  const outerR = outerDiameter / 2;
  const outerPieces = ccwCircleOuter(id, outerR);

  const brep = extrudedProfile(id, 'parallel-spline-hub', outerPieces, holePieces, length, outerR + 2);
  const crossSectionAreaMm2 = Math.PI * outerR * outerR - spaceRing.areaMm2;
  const analyticalVolumeMm3 = crossSectionAreaMm2 * length;

  return {
    brep,
    report: {
      generator: 'parallel-spline-hub@1',
      dimensions: {
        standard: 'ISO-14',
        series: base.series,
        kind: 'internal-hub',
        keys: base.keys,
        minorDiameter: dHub,
        majorDiameter: DHub,
        keyWidth: BHub,
        filletRadius,
        crossSectionAreaMm2,
        analyticalVolumeMm3,
      },
      length,
      outerDiameterMm: outerDiameter,
      backlashMm: backlash,
      radialClearanceMm: radialClearance,
      manufacturingValidated: false,
    },
  };
}

// ---- 3. Hub Bore Cut Helper & Coaxial Mate Clearance Verification -------------------------------------

/** Cut a standard involute or parallel spline bore directly through an existing target solid B-Rep. */
export function cutSplineBore(
  target: Brep,
  spec:
    | ({ readonly kind: 'involute' } & Omit<InvoluteSplineHubSpec, 'outerDiameter'>)
    | ({ readonly kind: 'parallel' } & Omit<ParallelSplineHubSpec, 'outerDiameter'>),
  options: { readonly id?: string; readonly zOffset?: number } = {},
): Brep {
  const id = options.id ?? 'spline_bore_cut';
  if (!spec || typeof spec !== 'object') {
    fail('INVALID_INPUT', 'cutSplineBore spec must be an object with kind "involute" or "parallel"');
  }
  if (spec.kind !== 'involute' && spec.kind !== 'parallel') {
    fail('INVALID_INPUT', `cutSplineBore spec.kind must be "involute" or "parallel" (got ${String((spec as { kind?: unknown }).kind)})`);
  }
  const zOffset = options.zOffset ?? 0;
  if (!Number.isFinite(zOffset)) fail('INVALID_INPUT', `zOffset must be finite (got ${String(zOffset)})`);

  let toolBrep: Brep;
  if (spec.kind === 'involute') {
    const base = resolveInvoluteBaseParams(spec);
    const length = requirePositiveFinite(spec.length, 'length', 'SPLINE_DIMENSIONS');
    const defaultBacklash = FIT_CLASS_BACKLASH_FACTOR[base.fitClass] * base.m;
    const spaceAllowance = requireNonNegativeFinite(spec.spaceWidthAllowance, 'spaceWidthAllowance', defaultBacklash / 2, 'SPLINE_DIMENSIONS');
    const radialClearance = requireNonNegativeFinite(spec.radialClearance, 'radialClearance', 0.08 * base.m, 'SPLINE_DIMENSIONS');
    const rfHub = base.r + base.m * (base.props.hfInt + base.x) + radialClearance;
    const raHub = base.r - base.m * (base.props.haInt - base.x) + radialClearance;
    if (!(raHub > 0)) fail('SPLINE_DIMENSIONS', `internal minor diameter (${(2 * raHub).toFixed(4)} mm) must be positive`);
    const eHub = base.m * (Math.PI / 2 + 2 * base.x * Math.tan(base.alpha)) + spaceAllowance;
    if (!(base.p - eHub > 0.1 * base.m)) {
      fail('SPLINE_DIMENSIONS', `internal hub tooth thickness (${(base.p - eHub).toFixed(4)} mm) collapsed due to excessive spaceWidthAllowance`);
    }
    const psiBaseSpace = eHub / base.d + inv(base.alpha);
    const rStart = Math.max(base.rb, raHub);
    const psiSpaceAtTip = psiBaseSpace - inv(Math.acos(Math.min(1, base.rb / rStart)));
    const hubTipToothThickness = 2 * raHub * (Math.PI / base.z - psiSpaceAtTip);
    if (!(hubTipToothThickness >= 0.05 * base.m)) {
      fail(
        'SPLINE_POINTED_TIP',
        `internal hub tip tooth thickness (${hubTipToothThickness.toFixed(4)} mm) collapsed below 0.05·m (${(0.05 * base.m).toFixed(4)} mm)`,
      );
    }
    const spaceRing = buildInvoluteRingPieces({
      id: `${id}_tool`,
      z: base.z,
      m: base.m,
      rb: base.rb,
      ra: rfHub,
      rf: raHub,
      psiBase: psiBaseSpace,
      tol: base.tol,
      rootFilletRadius: 0,
      phaseOffset: 0,
      kind: 'internal-hub',
    });
    toolBrep = extrudedProfile(`${id}_tool`, 'spline-bore-tool', spaceRing.pieces, [], length, rfHub + base.m);
  } else {
    const base = resolveParallelBaseParams(spec);
    const length = requirePositiveFinite(spec.length, 'length', 'SPLINE_DIMENSIONS');
    const backlash = requireNonNegativeFinite(spec.backlash, 'backlash', 0.08, 'SPLINE_DIMENSIONS');
    const radialClearance = requireNonNegativeFinite(spec.radialClearance, 'radialClearance', 0.10, 'SPLINE_DIMENSIONS');
    const filletRadius = requireNonNegativeFinite(spec.filletRadius, 'filletRadius', 0, 'SPLINE_DIMENSIONS');
    const spaceRing = buildParallelSplineRingPieces({
      id: `${id}_tool`,
      keys: base.keys,
      rMinor: (base.minorDiameter + radialClearance) / 2,
      rMajor: (base.majorDiameter + radialClearance) / 2,
      keyWidth: base.keyWidth + backlash,
      filletRadius,
    });
    toolBrep = extrudedProfile(`${id}_tool`, 'spline-bore-tool', spaceRing.pieces, [], length, (base.majorDiameter + radialClearance) / 2 + 2);
  }

  const placedTool = zOffset === 0
    ? toolBrep
    : transformBrep(toolBrep, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, zOffset] });
  return booleanAnalytic(target, placedTool, 'difference', { id });
}

/**
 * Verify coaxial assembly clearance between a generated external spline shaft and internal spline hub
 * (both analytical radial/circumferential clearance and optional 3D B-Rep interference check).
 */
export function checkSplinePairClearance(
  shaft: { readonly brep: Brep; readonly report: InvoluteSplineReport | ParallelSplineReport },
  hub: { readonly brep: Brep; readonly report: InvoluteSplineReport | ParallelSplineReport },
  options: { readonly checkBooleanOverlap?: boolean } = {},
): SplinePairClearanceReport {
  const issues: string[] = [];
  const sDim = shaft.report.dimensions;
  const hDim = hub.report.dimensions;

  if (sDim.kind !== 'external-shaft' || hDim.kind !== 'internal-hub') {
    issues.push(`expected external-shaft + internal-hub pair, got ${sDim.kind} + ${hDim.kind}`);
  }

  let radialTipClearanceMm = 0;
  let radialRootClearanceMm = 0;
  let circumferentialBacklashMm = 0;

  if ('module' in sDim && 'module' in hDim) {
    if (sDim.module !== hDim.module) issues.push(`module mismatch (${sDim.module} vs ${hDim.module})`);
    if (sDim.teeth !== hDim.teeth) issues.push(`teeth mismatch (${sDim.teeth} vs ${hDim.teeth})`);
    if (sDim.pressureAngleDeg !== hDim.pressureAngleDeg) {
      issues.push(`pressureAngle mismatch (${sDim.pressureAngleDeg} vs ${hDim.pressureAngleDeg})`);
    }
    radialTipClearanceMm = (hDim.rootDiameter - sDim.tipDiameter) / 2;
    radialRootClearanceMm = (hDim.tipDiameter - sDim.rootDiameter) / 2;
    circumferentialBacklashMm = hDim.spaceWidth - sDim.toothThickness;
  } else if ('keys' in sDim && 'keys' in hDim) {
    if (sDim.keys !== hDim.keys) issues.push(`key count mismatch (${sDim.keys} vs ${hDim.keys})`);
    radialTipClearanceMm = (hDim.majorDiameter - sDim.majorDiameter) / 2;
    radialRootClearanceMm = (hDim.minorDiameter - sDim.minorDiameter) / 2;
    circumferentialBacklashMm = hDim.keyWidth - sDim.keyWidth;
  } else {
    issues.push('cannot pair an involute spline with a parallel-sided spline');
  }

  if (radialTipClearanceMm < -1e-6) {
    issues.push(`radial tip interference (${radialTipClearanceMm.toFixed(4)} mm)`);
  }
  if (radialRootClearanceMm < -1e-6) {
    issues.push(`radial root interference (${radialRootClearanceMm.toFixed(4)} mm)`);
  }
  if (circumferentialBacklashMm < -1e-6) {
    issues.push(`circumferential flank interference (${circumferentialBacklashMm.toFixed(4)} mm)`);
  }

  let booleanOverlapVolumeMm3: number | undefined;
  if (options.checkBooleanOverlap === true && issues.length === 0) {
    // Verify both B-reps are strictly valid and have zero 3D intersection volume.
    const sCheck = checkBrep(shaft.brep, { strict: true });
    const hCheck = checkBrep(hub.brep, { strict: true });
    if (!sCheck.valid) issues.push(`shaft B-rep invalid: ${sCheck.issues[0] ?? 'unknown'}`);
    if (!hCheck.valid) issues.push(`hub B-rep invalid: ${hCheck.issues[0] ?? 'unknown'}`);
    if (sCheck.valid && hCheck.valid) {
      try {
        const inter = booleanAnalytic(shaft.brep, hub.brep, 'intersection', { id: 'spline_pair_overlap_probe' });
        if (inter.bodies.length > 0) {
          const vol = brepMassProperties(inter, 1).volume;
          booleanOverlapVolumeMm3 = vol;
          if (vol > 1e-6) {
            issues.push(`coaxial 3D Boolean intersection detected solid overlap (${vol.toFixed(4)} mm³) between shaft and hub`);
          }
        } else {
          booleanOverlapVolumeMm3 = 0;
        }
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        issues.push(`coaxial 3D Boolean intersection check failed: ${detail}`);
      }
    }
  }

  const compatible = issues.length === 0;
  return {
    compatible,
    interferenceFree: compatible && radialTipClearanceMm >= 0 && radialRootClearanceMm >= 0 && circumferentialBacklashMm >= 0,
    radialTipClearanceMm,
    radialRootClearanceMm,
    circumferentialBacklashMm,
    ...(booleanOverlapVolumeMm3 !== undefined ? { booleanOverlapVolumeMm3 } : {}),
    issues,
  };
}
