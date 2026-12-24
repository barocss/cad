// Wave 18 Item 1 (#2362): NACA 4-Digit Airfoil Geometry Generator, Glauert Thin-Airfoil
// Zero-Lift Angle, and Prandtl Finite-Wing Aerodynamic Drag Polar Analyzer.
//
// Benchmarks CATIA / XFOIL / Abbott & von Doenhoff / Anderson "Fundamentals of Aerodynamics" / Raymer.

export type AeroPoint2D = readonly [number, number];

export interface Naca4AirfoilSpec {
  /** 4-digit NACA designation string (e.g. '0012', '2412', '4415'). */
  readonly code?: string;
  /** Or explicit dimensionless parameters: max camber m, camber position p, thickness ratio t. */
  readonly maxCamberFraction?: number;
  readonly maxCamberPosFraction?: number;
  readonly thicknessRatio?: number;
  /** Physical chord length in mm (default: 100 mm). */
  readonly chordMM?: number;
  /** Number of cosine-spaced panels per surface (default: 40). */
  readonly panelCountPerSide?: number;
  /** Use closed trailing-edge coefficient (-0.1036) so upper & lower surfaces meet at x=c (default: true). */
  readonly closedTrailingEdge?: boolean;
}

export interface Naca4AirfoilResult {
  readonly code: string;
  readonly chordMM: number;
  readonly maxCamberFraction: number;
  readonly maxCamberPosFraction: number;
  readonly thicknessRatio: number;
  /** Upper surface coordinates from LE (x=0) to TE (x=c) in mm. */
  readonly upperSurface: readonly AeroPoint2D[];
  /** Lower surface coordinates from LE (x=0) to TE (x=c) in mm. */
  readonly lowerSurface: readonly AeroPoint2D[];
  /** Mean camber line coordinates from LE to TE in mm. */
  readonly camberLine: readonly AeroPoint2D[];
  /** Closed CCW airfoil perimeter polygon (TE -> upper -> LE -> lower -> TE) ready for sketch/B-rep extrusion. */
  readonly closedContour: readonly AeroPoint2D[];
  readonly crossSectionAreaMM2: number;
  readonly perimeterMM: number;
  readonly maxThicknessMM: number;
  /** Glauert thin-airfoil zero-lift angle of attack alpha_L0 in degrees (<= 0 for positive camber). */
  readonly zeroLiftAngleDeg: number;
  /** Glauert thin-airfoil quarter-chord pitching moment coefficient Cm_ac. */
  readonly pitchingMomentCmAc: number;
}

const MIN_PANELS_PER_SIDE = 10;
const MAX_PANELS_PER_SIDE = 2000;
const VALID_BOUNDARY_LAYER_REGIMES: ReadonlySet<'laminar' | 'turbulent'> = new Set([
  'laminar',
  'turbulent',
]);

function parseNaca4Params(spec: {
  readonly code?: string;
  readonly maxCamberFraction?: number;
  readonly maxCamberPosFraction?: number;
  readonly thicknessRatio?: number;
}): { code: string; m: number; p: number; t: number } {
  let code: string;
  let m: number;
  let p: number;
  let t: number;

  if (spec.code !== undefined) {
    const clean = spec.code.trim();
    if (!/^\d{4}$/.test(clean)) {
      throw new RangeError(`Invalid NACA 4-digit airfoil code "${spec.code}". Expected 4 digits like "2412" or "0012".`);
    }
    code = clean;
    m = Number(clean[0]) / 100;
    p = Number(clean[1]) / 10;
    t = Number(clean.slice(2)) / 100;
  } else {
    m = spec.maxCamberFraction ?? 0;
    p = spec.maxCamberPosFraction ?? (m > 0 ? 0.4 : 0);
    t = spec.thicknessRatio ?? 0.12;
    const d1 = Math.round(m * 100);
    const d2 = Math.round(p * 10);
    const d34 = String(Math.round(t * 100)).padStart(2, '0');
    code = `${d1}${d2}${d34}`;
  }

  // Enforce identical physical & finite domain validation for both spec.code and explicit params (#3820):
  // t in (0, 0.4], m in [0, 0.1], p in [0, 1), and cambered sections (m > 0) require p in (0, 1).
  if (
    !Number.isFinite(m) || m < 0 || m > 0.1
    || !Number.isFinite(p) || p < 0 || p >= 1
    || (m > 0 && !(p > 0 && p < 1))
    || !Number.isFinite(t) || !(t > 0 && t <= 0.4)
  ) {
    throw new RangeError(
      `Invalid NACA 4-digit parameters (code="${code}", m=${m}, p=${p}, t=${t}): requires finite m in [0, 0.1], t in (0, 0.4], and m === 0 or p in (0, 1).`,
    );
  }
  return { code, m, p, t };
}

function camberSlopeAt(xFrac: number, m: number, p: number): number {
  if (m <= 0 || p <= 0) return 0;
  if (xFrac < p) {
    return ((2 * m) / (p * p)) * (p - xFrac);
  }
  return ((2 * m) / ((1 - p) * (1 - p))) * (p - xFrac);
}

/** Computes exact Glauert thin-airfoil Fourier coefficients A1, A2 -> alpha_L0 and Cm_ac. */
function computeGlauertThinAirfoil(m: number, p: number): { alphaL0Deg: number; cmAc: number } {
  if (m <= 0 || p <= 0) return { alphaL0Deg: 0, cmAc: 0 };
  const N = 400;
  const dTheta = Math.PI / N;
  let intL0 = 0;
  let intA1 = 0;
  let intA2 = 0;
  for (let i = 0; i < N; i++) {
    const th = (i + 0.5) * dTheta;
    const x = 0.5 * (1 - Math.cos(th));
    const dydx = camberSlopeAt(x, m, p);
    intL0 += dydx * (Math.cos(th) - 1) * dTheta;
    intA1 += dydx * Math.cos(th) * dTheta;
    intA2 += dydx * Math.cos(2 * th) * dTheta;
  }
  const alphaL0Rad = -intL0 / Math.PI;
  const A1 = (2 / Math.PI) * intA1;
  const A2 = (2 / Math.PI) * intA2;
  // Exact Glauert thin-airfoil quarter-chord pitching moment: Cm_ac = (pi / 4) * (A2 - A1)
  const cmAc = (Math.PI / 4) * (A2 - A1);
  return { alphaL0Deg: (alphaL0Rad * 180) / Math.PI, cmAc };
}

/**
 * Generates cosine-spaced NACA 4-digit airfoil coordinates, closed CCW contour, geometric area,
 * and Glauert thin-airfoil zero-lift angle & quarter-chord pitching moment coefficient.
 */
export function generateNaca4Airfoil(spec: Naca4AirfoilSpec): Naca4AirfoilResult {
  const { code, m, p, t } = parseNaca4Params(spec);
  const chord = spec.chordMM ?? 100;
  const rawPanels = spec.panelCountPerSide ?? 40;
  if (
    !Number.isInteger(rawPanels)
    || rawPanels < MIN_PANELS_PER_SIDE
    || rawPanels > MAX_PANELS_PER_SIDE
  ) {
    throw new RangeError(
      `panelCountPerSide must be a finite integer in [${MIN_PANELS_PER_SIDE}, ${MAX_PANELS_PER_SIDE}] (got ${rawPanels}).`,
    );
  }
  const nPanels = rawPanels;
  const closedTE = spec.closedTrailingEdge ?? true;
  if (!Number.isFinite(chord) || !(chord > 0)) {
    throw new RangeError('chordMM must be a positive finite number.');
  }

  const a4 = closedTE ? -0.1036 : -0.1015;
  const upperSurface: [number, number][] = [];
  const lowerSurface: [number, number][] = [];
  const camberLine: [number, number][] = [];

  let maxThicknessMM = 0;
  for (let i = 0; i <= nPanels; i++) {
    const beta = (i / nPanels) * Math.PI;
    const x = 0.5 * (1 - Math.cos(beta));
    const yt =
      5 * t * (0.2969 * Math.sqrt(x) - 0.1260 * x - 0.3516 * x * x + 0.2843 * x * x * x + a4 * x * x * x * x);
    if (2 * yt * chord > maxThicknessMM) maxThicknessMM = 2 * yt * chord;

    let yc = 0;
    let dydx = 0;
    if (m > 0 && p > 0) {
      if (x < p) {
        yc = (m / (p * p)) * (2 * p * x - x * x);
      } else {
        yc = (m / ((1 - p) * (1 - p))) * (1 - 2 * p + 2 * p * x - x * x);
      }
      dydx = camberSlopeAt(x, m, p);
    }
    const theta = Math.atan(dydx);
    const sinT = Math.sin(theta);
    const cosT = Math.cos(theta);

    const xu = (x - yt * sinT) * chord;
    const yu = (yc + yt * cosT) * chord;
    const xl = (x + yt * sinT) * chord;
    const yl = (yc - yt * cosT) * chord;

    upperSurface.push([xu, yu]);
    lowerSurface.push([xl, yl]);
    camberLine.push([x * chord, yc * chord]);
  }

  // Build closed CCW contour: TE -> upper (reverse) -> LE -> lower (forward, skipping dup LE)
  const closedContour: [number, number][] = [];
  for (let i = nPanels; i >= 0; i--) closedContour.push(upperSurface[i]);
  for (let i = 1; i <= nPanels; i++) {
    if (closedTE && i === nPanels) continue; // exact closed TE matches first point
    closedContour.push(lowerSurface[i]);
  }

  let area2 = 0;
  let perimeterMM = 0;
  for (let i = 0; i < closedContour.length; i++) {
    const a = closedContour[i];
    const b = closedContour[(i + 1) % closedContour.length];
    area2 += a[0] * b[1] - b[0] * a[1];
    perimeterMM += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }

  const { alphaL0Deg, cmAc } = computeGlauertThinAirfoil(m, p);

  return {
    code,
    chordMM: chord,
    maxCamberFraction: m,
    maxCamberPosFraction: p,
    thicknessRatio: t,
    upperSurface,
    lowerSurface,
    camberLine,
    closedContour,
    crossSectionAreaMM2: 0.5 * Math.abs(area2),
    perimeterMM,
    maxThicknessMM,
    zeroLiftAngleDeg: alphaL0Deg,
    pitchingMomentCmAc: cmAc,
  };
}

// ---------------------------------------------------------------------------
// Finite-Wing Prandtl Lifting-Line & Boundary-Layer Drag Polar Analyzer
// ---------------------------------------------------------------------------

export interface FiniteWingAeroSpec {
  readonly nacaCode?: string;
  readonly maxCamberFraction?: number;
  readonly maxCamberPosFraction?: number;
  readonly thicknessRatio?: number;
  /** Wingspan b in meters. */
  readonly spanM: number;
  /** Mean aerodynamic chord c in meters. */
  readonly meanChordM: number;
  /** Geometric angle of attack alpha in degrees. */
  readonly angleOfAttackDeg: number;
  /** Freestream airspeed V in m/s. */
  readonly airspeedMPerSec: number;
  /** Air density rho in kg/m^3 (default: 1.225 ISA sea level). */
  readonly airDensityKgPerM3?: number;
  /** Dynamic viscosity mu in Pa*s (default: 1.789e-5 ISA sea level). */
  readonly airViscosityPaSec?: number;
  /** Oswald span efficiency factor e in (0.5, 1.0] (default: 0.85). */
  readonly oswaldEfficiencyE?: number;
  /** Boundary-layer friction regime: 'laminar' (Blasius) or 'turbulent' (Prandtl-Schlichting; default: 'turbulent'). */
  readonly boundaryLayerRegime?: 'laminar' | 'turbulent';
  /** Local speed of sound a in m/s for Mach compressibility regime check (default: 340.29 m/s ISA sea level). */
  readonly speedOfSoundMPerSec?: number;
}

export interface FiniteWingAeroResult {
  readonly wingAreaM2: number;
  readonly aspectRatio: number;
  readonly dynamicPressurePa: number;
  readonly reynoldsNumber: number;
  readonly machNumber: number;
  readonly compressibilityRegime: 'incompressible' | 'subsonic-compressible' | 'transonic-or-supersonic';
  readonly incompressibleModelValid: boolean;
  readonly warnings: readonly string[];
  readonly zeroLiftAngleDeg: number;
  /** 3D finite-wing lift-curve slope dCL/dalpha in 1/rad. */
  readonly liftCurveSlopePerRad: number;
  readonly liftCoeffCL: number;
  readonly skinFrictionCoeffCf: number;
  readonly airfoilFormFactor: number;
  readonly parasiteDragCoeffCD0: number;
  readonly inducedDragCoeffCDi: number;
  readonly totalDragCoeffCD: number;
  readonly liftToDragRatio: number;
  /** Theoretical peak L/D and optimal lift coefficient CL_opt for maximum glide range. */
  readonly maxLiftToDragRatio: number;
  readonly optimalLiftCoeffCL: number;
  /** Dimensional aerodynamic forces (N) and required thrust power (W). */
  readonly liftForceN: number;
  readonly parasiteDragForceN: number;
  readonly inducedDragForceN: number;
  readonly totalDragForceN: number;
  readonly requiredThrustPowerW: number;
}

/**
 * Evaluates 3D finite-wing aerodynamic performance combining Glauert zero-lift angle,
 * Prandtl finite-wing lift-curve slope, induced drag, and Blasius/Prandtl-Schlichting
 * skin-friction + Raymer form-factor parasite drag.
 */
export function analyzeFiniteWingAero(spec: FiniteWingAeroSpec): FiniteWingAeroResult {
  const { m, p, t } = parseNaca4Params({
    code: spec.nacaCode,
    maxCamberFraction: spec.maxCamberFraction,
    maxCamberPosFraction: spec.maxCamberPosFraction,
    thicknessRatio: spec.thicknessRatio,
  });
  const b = spec.spanM;
  const c = spec.meanChordM;
  const V = spec.airspeedMPerSec;
  const rho = spec.airDensityKgPerM3 ?? 1.225;
  const mu = spec.airViscosityPaSec ?? 1.789e-5;
  const e = spec.oswaldEfficiencyE ?? 0.85;
  const bl = spec.boundaryLayerRegime ?? 'turbulent';
  const aSound = spec.speedOfSoundMPerSec ?? 340.29;

  if (!VALID_BOUNDARY_LAYER_REGIMES.has(bl)) {
    throw new RangeError(
      `boundaryLayerRegime must be 'laminar' or 'turbulent' (got ${String(bl)}).`,
    );
  }

  if (
    !Number.isFinite(b) || !(b > 0)
    || !Number.isFinite(c) || !(c > 0)
    || !Number.isFinite(V) || !(V > 0)
    || !Number.isFinite(rho) || !(rho > 0)
    || !Number.isFinite(mu) || !(mu > 0)
    || !Number.isFinite(e) || !(e > 0.3 && e <= 1.0)
    || !Number.isFinite(aSound) || !(aSound > 0)
    || !Number.isFinite(spec.angleOfAttackDeg)
  ) {
    throw new RangeError('FiniteWingAeroSpec requires positive finite span, chord, airspeed, fluid properties, speedOfSound, finite angleOfAttackDeg, and e in (0.3, 1].');
  }

  const S = b * c;
  const AR = b / c;
  const q = 0.5 * rho * V * V;
  const Re = (rho * V * c) / mu;
  const machNumber = V / aSound;
  const compressibilityRegime: FiniteWingAeroResult['compressibilityRegime'] =
    machNumber < 0.3
      ? 'incompressible'
      : machNumber < 0.7
        ? 'subsonic-compressible'
        : 'transonic-or-supersonic';
  const incompressibleModelValid = machNumber < 0.3;
  const warnings: string[] = [];
  if (machNumber >= 0.7) {
    warnings.push(
      `Mach ${machNumber.toFixed(2)} >= 0.70 (transonic/supersonic/hypersonic): incompressible Prandtl lifting-line theory is invalid in this flow regime; use compressible/shock aerodynamics.`,
    );
  } else if (machNumber >= 0.3) {
    warnings.push(
      `Mach ${machNumber.toFixed(2)} >= 0.30 (subsonic compressible): Prandtl-Glauert compressibility corrections are required for accurate lift and drag.`,
    );
  }

  const { alphaL0Deg } = computeGlauertThinAirfoil(m, p);
  // Prandtl finite-wing lift-curve slope a = 2*pi / (1 + 2 / (e * AR))
  const a0 = 2 * Math.PI;
  const a3D = a0 / (1 + a0 / (Math.PI * e * AR));
  const alphaEffRad = ((spec.angleOfAttackDeg - alphaL0Deg) * Math.PI) / 180;
  const CL = a3D * alphaEffRad;

  // Flat-plate skin-friction coefficient Cf
  const Cf = bl === 'laminar'
    ? 1.328 / Math.sqrt(Math.max(100, Re))
    : 0.455 / Math.pow(Math.log10(Math.max(1000, Re)), 2.58);

  // Raymer subsonic wing airfoil form factor & wetted area ratio (max thickness at x/c = 0.30 for NACA 4-digit)
  const formFactor = 1 + (0.6 / 0.30) * t + 100 * Math.pow(t, 4);
  const sWetOverS = 2 * (1 + 0.25 * t);
  const CD0 = Cf * formFactor * sWetOverS;
  const CDi = (CL * CL) / (Math.PI * e * AR);
  const CD = CD0 + CDi;

  const liftToDragRatio = CD > 1e-12 ? CL / CD : 0;
  const maxLiftToDragRatio = 0.5 * Math.sqrt((Math.PI * e * AR) / Math.max(1e-9, CD0));
  const optimalLiftCoeffCL = Math.sqrt(Math.PI * e * AR * CD0);

  const liftForceN = q * S * CL;
  const parasiteDragForceN = q * S * CD0;
  const inducedDragForceN = q * S * CDi;
  const totalDragForceN = parasiteDragForceN + inducedDragForceN;
  const requiredThrustPowerW = totalDragForceN * V;

  return {
    wingAreaM2: S,
    aspectRatio: AR,
    dynamicPressurePa: q,
    reynoldsNumber: Re,
    machNumber,
    compressibilityRegime,
    incompressibleModelValid,
    warnings,
    zeroLiftAngleDeg: alphaL0Deg,
    liftCurveSlopePerRad: a3D,
    liftCoeffCL: CL,
    skinFrictionCoeffCf: Cf,
    airfoilFormFactor: formFactor,
    parasiteDragCoeffCD0: CD0,
    inducedDragCoeffCDi: CDi,
    totalDragCoeffCD: CD,
    liftToDragRatio,
    maxLiftToDragRatio,
    optimalLiftCoeffCL,
    liftForceN,
    parasiteDragForceN,
    inducedDragForceN,
    totalDragForceN,
    requiredThrustPowerW,
  };
}
