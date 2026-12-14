// Wave 14 Item 1 (#2336): Sheet-Metal Deep-Drawing, Blank Sizing, Limiting Drawing Ratio (LDR),
// Multi-Stage Redraw Scheduling, & Elastic-Plastic Bend Springback Predictor.
//
// Benchmarks CATIA Generative Sheetmetal / SolidWorks Forming / AutoForm / Kalpakjian & Schmid Ch. 16.

export type SheetFormingMaterialId =
  | 'dc04-mild-steel'
  | 'ss304-stainless'
  | 'al5052-o'
  | 'al6061-t6'
  | 'c260-brass'
  | 'ti6al4v-annealed';

export interface SheetFormingMaterial {
  readonly id: SheetFormingMaterialId;
  readonly name: string;
  readonly elasticModulusMPa: number;
  readonly poissonsRatio: number;
  readonly yieldStrengthMPa: number;
  readonly ultimateTensileMPa: number;
  /** Tensile reduction of area (0..1) for Datsko-Yang minimum bend radius. */
  readonly reductionOfArea: number;
  /** Lankford average normal anisotropy r-bar (higher r-bar improves deep drawability). */
  readonly lankfordRBar: number;
  /** Strain-hardening exponent n (Hollomon sigma = K * eps^n). */
  readonly strainHardeningN: number;
  /** Recommended maximum first-draw Limiting Drawing Ratio (D0 / d1). */
  readonly maxFirstDrawLdr: number;
  /** Recommended subsequent redraw ratio (d_{i-1} / d_i). */
  readonly maxRedrawRatio: number;
  /** Recommended blank-holder pressure as a fraction of yield strength. */
  readonly blankHolderYieldFraction: number;
}

export const SHEET_FORMING_MATERIALS: Readonly<Record<SheetFormingMaterialId, SheetFormingMaterial>> = {
  'dc04-mild-steel': {
    id: 'dc04-mild-steel',
    name: 'DC04 / SPCC Deep-Drawing Cold-Rolled Steel',
    elasticModulusMPa: 205000,
    poissonsRatio: 0.30,
    yieldStrengthMPa: 185,
    ultimateTensileMPa: 310,
    reductionOfArea: 0.62,
    lankfordRBar: 1.75,
    strainHardeningN: 0.22,
    maxFirstDrawLdr: 2.10,
    maxRedrawRatio: 1.28,
    blankHolderYieldFraction: 0.015,
  },
  'ss304-stainless': {
    id: 'ss304-stainless',
    name: 'AISI 304 Austenitic Stainless Steel (Annealed)',
    elasticModulusMPa: 193000,
    poissonsRatio: 0.29,
    yieldStrengthMPa: 260,
    ultimateTensileMPa: 620,
    reductionOfArea: 0.60,
    lankfordRBar: 1.05,
    strainHardeningN: 0.45,
    maxFirstDrawLdr: 2.00,
    maxRedrawRatio: 1.25,
    blankHolderYieldFraction: 0.020,
  },
  'al5052-o': {
    id: 'al5052-o',
    name: 'Aluminum 5052-O (Forming Grade)',
    elasticModulusMPa: 70300,
    poissonsRatio: 0.33,
    yieldStrengthMPa: 90,
    ultimateTensileMPa: 195,
    reductionOfArea: 0.50,
    lankfordRBar: 0.72,
    strainHardeningN: 0.23,
    maxFirstDrawLdr: 1.95,
    maxRedrawRatio: 1.24,
    blankHolderYieldFraction: 0.015,
  },
  'al6061-t6': {
    id: 'al6061-t6',
    name: 'Aluminum 6061-T6 (Structural Temper)',
    elasticModulusMPa: 68900,
    poissonsRatio: 0.33,
    yieldStrengthMPa: 276,
    ultimateTensileMPa: 310,
    reductionOfArea: 0.28,
    lankfordRBar: 0.65,
    strainHardeningN: 0.06,
    maxFirstDrawLdr: 1.65,
    maxRedrawRatio: 1.18,
    blankHolderYieldFraction: 0.018,
  },
  'c260-brass': {
    id: 'c260-brass',
    name: 'C260 Cartridge Brass (Annealed)',
    elasticModulusMPa: 110000,
    poissonsRatio: 0.34,
    yieldStrengthMPa: 110,
    ultimateTensileMPa: 325,
    reductionOfArea: 0.68,
    lankfordRBar: 0.92,
    strainHardeningN: 0.49,
    maxFirstDrawLdr: 2.15,
    maxRedrawRatio: 1.30,
    blankHolderYieldFraction: 0.015,
  },
  'ti6al4v-annealed': {
    id: 'ti6al4v-annealed',
    name: 'Ti-6Al-4V Grade 5 Titanium (Cold Forming)',
    elasticModulusMPa: 114000,
    poissonsRatio: 0.34,
    yieldStrengthMPa: 880,
    ultimateTensileMPa: 950,
    reductionOfArea: 0.24,
    lankfordRBar: 2.20,
    strainHardeningN: 0.08,
    maxFirstDrawLdr: 1.60,
    maxRedrawRatio: 1.15,
    blankHolderYieldFraction: 0.020,
  },
};

// ---------------------------------------------------------------------------
// Sheet-Metal Bend Springback & V-Die Press Tonnage
// ---------------------------------------------------------------------------

export interface SheetBendSpringbackSpec {
  readonly material: SheetFormingMaterialId | SheetFormingMaterial;
  /** Sheet thickness t in mm. */
  readonly thicknessMM: number;
  /** Target / punch inside bend radius Ri in mm. */
  readonly insideRadiusMM: number;
  /** Desired final unloaded bend angle in degrees (0 < angle <= 180, e.g. 90). */
  readonly targetBendAngleDeg: number;
  /** Bend line length L in mm (for press brake force calculation). */
  readonly bendLengthMM: number;
  /** Optional V-die opening width W in mm (default: 8 * thicknessMM). */
  readonly vDieOpeningMM?: number;
  /** Die factor K_bf (default: 1.33 for V-die air bending; 1.2 for wide V, 0.33 for wipe die). */
  readonly dieFactorKbf?: number;
}

export interface SheetBendSpringbackResult {
  readonly materialName: string;
  /** Gardiner plane-strain springback factor Ks = theta_final / theta_loaded in [0, 1]. */
  readonly springbackFactorKs: number;
  /** Springback angular recovery delta_theta = theta_overbend - theta_final in degrees. */
  readonly springbackAngleDeg: number;
  /** Required loaded (overbend) angle in degrees so part springs back to targetBendAngleDeg. */
  readonly requiredOverbendAngleDeg: number;
  /** Unloaded inside bend radius Rf (mm) if formed on punch of radius insideRadiusMM. */
  readonly unloadedInsideRadiusMM: number;
  /** Recommended tighter punch radius (mm) so unloaded radius equals insideRadiusMM. */
  readonly compensatedPunchRadiusMM: number;
  /** Datsko-Yang minimum bend radius R_min (mm) to avoid outer-fiber cracking. */
  readonly minBendRadiusMM: number;
  readonly passesMinBendRadius: boolean;
  /** Air V-die bending force in Newtons and metric tonnes. */
  readonly bendingForceN: number;
  readonly bendingTonnageMetricTonnes: number;
  /** True if the bend stays purely elastic (Ks <= 0.05) and cannot be permanently formed. */
  readonly purelyElasticWarning: boolean;
}

function resolveMaterial(mat: SheetFormingMaterialId | SheetFormingMaterial): SheetFormingMaterial {
  if (typeof mat === 'string') {
    if (!Object.prototype.hasOwnProperty.call(SHEET_FORMING_MATERIALS, mat)) {
      throw new RangeError(`Unsupported sheet forming material ID: ${mat}`);
    }
    return SHEET_FORMING_MATERIALS[mat];
  }
  if (!mat || typeof mat !== 'object') {
    throw new RangeError('SheetFormingMaterial must be a known material ID or valid material specification object.');
  }
  if (
    !Number.isFinite(mat.elasticModulusMPa) || !(mat.elasticModulusMPa > 0) ||
    !Number.isFinite(mat.poissonsRatio) || !(mat.poissonsRatio >= 0 && mat.poissonsRatio < 1) ||
    !Number.isFinite(mat.yieldStrengthMPa) || !(mat.yieldStrengthMPa > 0) ||
    !Number.isFinite(mat.ultimateTensileMPa) || !(mat.ultimateTensileMPa > 0) ||
    !Number.isFinite(mat.reductionOfArea) || !(mat.reductionOfArea >= 0 && mat.reductionOfArea <= 1) ||
    !Number.isFinite(mat.strainHardeningN) || !(mat.strainHardeningN >= 0) ||
    !Number.isFinite(mat.maxFirstDrawLdr) || !(mat.maxFirstDrawLdr > 1) ||
    !Number.isFinite(mat.maxRedrawRatio) || !(mat.maxRedrawRatio > 1) ||
    !Number.isFinite(mat.blankHolderYieldFraction) || !(mat.blankHolderYieldFraction >= 0)
  ) {
    throw new RangeError('Custom SheetFormingMaterial contains invalid or non-finite mechanical/forming properties.');
  }
  return mat;
}

/**
 * Predicts elastic-plastic sheet-metal bend springback (Gardiner plane-strain formulation),
 * required overbend compensation, Datsko-Yang minimum bend radius, and V-die press brake force.
 */
export function analyzeSheetBendSpringback(
  spec: SheetBendSpringbackSpec,
): SheetBendSpringbackResult {
  const mat = resolveMaterial(spec.material);
  const t = spec.thicknessMM;
  const ri = spec.insideRadiusMM;
  const thetaFinal = spec.targetBendAngleDeg;
  const L = spec.bendLengthMM;
  if (
    !Number.isFinite(t) || !(t > 0) ||
    !Number.isFinite(ri) || !(ri >= 0) ||
    !Number.isFinite(thetaFinal) || !(thetaFinal > 0 && thetaFinal <= 180) ||
    !Number.isFinite(L) || !(L > 0)
  ) {
    throw new RangeError('SheetBendSpringbackSpec requires finite positive thicknessMM, bendLengthMM, insideRadiusMM >= 0, and 0 < targetBendAngleDeg <= 180.');
  }

  const ePrime = mat.elasticModulusMPa / (1 - mat.poissonsRatio * mat.poissonsRatio);
  const rm = ri + 0.5 * t;
  const u = (mat.yieldStrengthMPa * rm) / (ePrime * t);

  // Gardiner exact springback ratio Ks = 4*u^3 - 3*u + 1 for u < 0.5, else 0 (purely elastic)
  const rawKs = u >= 0.5 ? 0 : Math.max(0, Math.min(1, 4 * u * u * u - 3 * u + 1));
  const purelyElasticWarning = rawKs <= 0.05;
  const ksSafe = Math.max(0.05, rawKs);

  const requiredOverbendAngleDeg = thetaFinal / ksSafe;
  const springbackAngleDeg = requiredOverbendAngleDeg - thetaFinal;
  const unloadedInsideRadiusMM = rm / ksSafe - 0.5 * t;
  const compensatedPunchRadiusMM = Math.max(0, rm * ksSafe - 0.5 * t);

  // Datsko-Yang minimum bend radius (Kalpakjian Eq. 16.4)
  const ra = Math.max(0.01, Math.min(0.95, mat.reductionOfArea));
  const rMinOverT = ra < 0.2
    ? 1 / (2 * ra) - 1
    : ((1 - ra) * (1 - ra)) / (2 * ra - ra * ra);
  const minBendRadiusMM = Math.max(0, rMinOverT * t);

  // Air V-die bending force F = Kbf * Su * L * t^2 / W
  const W = spec.vDieOpeningMM ?? 8 * t;
  if (!Number.isFinite(W) || !(W > 0)) throw new RangeError('vDieOpeningMM must be a finite positive number.');
  const kbf = spec.dieFactorKbf ?? 1.33;
  if (!Number.isFinite(kbf) || !(kbf > 0)) throw new RangeError('dieFactorKbf must be a finite positive number.');
  const bendingForceN = (kbf * mat.ultimateTensileMPa * L * t * t) / W;

  return {
    materialName: mat.name,
    springbackFactorKs: rawKs,
    springbackAngleDeg,
    requiredOverbendAngleDeg,
    unloadedInsideRadiusMM,
    compensatedPunchRadiusMM,
    minBendRadiusMM,
    passesMinBendRadius: ri >= minBendRadiusMM - 1e-9,
    bendingForceN,
    bendingTonnageMetricTonnes: bendingForceN / 9806.65,
    purelyElasticWarning,
  };
}

// ---------------------------------------------------------------------------
// Deep-Drawing Circular Blank Sizing, LDR & Multi-Stage Redraw Scheduler
// ---------------------------------------------------------------------------

export interface DeepDrawingCupSpec {
  readonly material: SheetFormingMaterialId | SheetFormingMaterial;
  /** Final cylindrical cup mean diameter d in mm. */
  readonly cupDiameterMM: number;
  /** Final cup height h in mm (measured from outer bottom to rim/flange plane). */
  readonly cupHeightMM: number;
  /** Sheet blank thickness t in mm. */
  readonly thicknessMM: number;
  /** Bottom punch corner radius rc in mm (default: 4 * thicknessMM). */
  readonly bottomCornerRadiusMM?: number;
  /** Optional outer flange diameter df in mm (must be >= cupDiameterMM; default: cupDiameterMM = no flange). */
  readonly flangeDiameterMM?: number;
  /** Optional die entry radius r_die in mm for blank-holder contact area (default: 6 * thicknessMM). */
  readonly dieEntryRadiusMM?: number;
}

export interface DeepDrawStage {
  readonly stage: number;
  readonly inputDiameterMM: number;
  readonly outputDiameterMM: number;
  /** Stage draw ratio (inputDiameter / outputDiameter). */
  readonly drawRatio: number;
  /** Percent diameter reduction (1 - output/input) * 100. */
  readonly reductionPercent: number;
  /** Estimated punch drawing force for this stage in Newtons. */
  readonly stageDrawForceN: number;
  readonly annealRecommendedBeforeStage: boolean;
}

export interface DeepDrawingCupResult {
  readonly materialName: string;
  /** Total equal-area cup surface area in mm^2. */
  readonly cupSurfaceAreaMM2: number;
  /** Exact equal-area circular blank diameter D0 in mm. */
  readonly blankDiameterMM: number;
  /** Overall draw ratio D0 / d_final. */
  readonly totalDrawRatio: number;
  /** Overall percent reduction (1 - d_final / D0) * 100. */
  readonly totalReductionPercent: number;
  /** Material allowable first-draw LDR. */
  readonly allowableFirstDrawLdr: number;
  /** True if part can be formed in a single draw pass without redraw dies. */
  readonly feasibleInSingleDraw: boolean;
  /** Planned draw + redraw pass schedule. */
  readonly stages: readonly DeepDrawStage[];
  /** Peak punch drawing force across stages (N). */
  readonly maxPunchDrawForceN: number;
  /** First-draw blank-holder force (N) to prevent flange wrinkling. */
  readonly blankHolderForceN: number;
  /** Total required double-action press capacity (punch + blank-holder) in metric tonnes. */
  readonly totalPressTonnageMetricTonnes: number;
  /** Cup wall tensile tearing limit force at stage 1 (N). */
  readonly wallTearingForceLimitN: number;
  /** Wall tearing safety factor F_tear / F_draw_stage1 (> 1.0 avoids cup bottom fracture). */
  readonly wallTearingSafetyFactor: number;
}

/**
 * Analyzes cylindrical sheet-metal deep drawing: computes exact equal-surface-area blank diameter,
 * schedules multi-stage redraws against material LDR, and sizes punch, blank-holder, and tearing forces.
 */
export function analyzeDeepDrawingCup(spec: DeepDrawingCupSpec): DeepDrawingCupResult {
  const mat = resolveMaterial(spec.material);
  const d = spec.cupDiameterMM;
  const h = spec.cupHeightMM;
  const t = spec.thicknessMM;
  if (
    !Number.isFinite(d) || !(d > 0) ||
    !Number.isFinite(h) || !(h > 0) ||
    !Number.isFinite(t) || !(t > 0)
  ) {
    throw new RangeError('DeepDrawingCupSpec requires finite positive cupDiameterMM, cupHeightMM, and thicknessMM.');
  }
  const rc = spec.bottomCornerRadiusMM ?? Math.min(4 * t, 0.25 * d, h);
  if (!Number.isFinite(rc) || !(rc >= 0) || rc > 0.5 * d || rc > h) {
    throw new RangeError('bottomCornerRadiusMM must be finite, non-negative, and not exceed cupDiameterMM / 2 or cupHeightMM.');
  }
  const df = spec.flangeDiameterMM ?? d;
  if (!Number.isFinite(df) || df < d) {
    throw new RangeError('flangeDiameterMM must be finite and cannot be smaller than cupDiameterMM.');
  }
  const rDie = spec.dieEntryRadiusMM ?? 6 * t;
  if (!Number.isFinite(rDie) || !(rDie >= 0)) {
    throw new RangeError('dieEntryRadiusMM must be finite and non-negative.');
  }

  // Exact Pappus surface area: flat bottom + quarter-torus corner + cylindrical wall + optional flat flange
  const dBot = d - 2 * rc;
  const areaBottom = 0.25 * Math.PI * dBot * dBot;
  // Quarter-torus surface area around vertical axis:
  // Centroid of quarter-circle arc of radius rc has horizontal distance (2*rc/pi) from arc center (dBot/2).
  // Arc length = pi*rc/2 -> revolution radius = dBot/2 + 2*rc/pi -> A_corner = 2*pi*(dBot/2 + 2*rc/pi)*(pi*rc/2)
  // Wait: for outer quarter-torus bulging from dBot/2 out to d/2 = dBot/2 + rc:
  // x(theta) = dBot/2 + rc * sin(theta), theta in [0, pi/2]
  // A = int_0^{pi/2} 2*pi*(dBot/2 + rc*sin(theta))*rc dtheta = pi^2*dBot*rc/2 + 2*pi*rc^2.
  const areaCorner = 0.5 * Math.PI * Math.PI * dBot * rc + 2 * Math.PI * rc * rc;
  const areaWall = Math.PI * d * (h - rc);
  const areaFlange = 0.25 * Math.PI * (df * df - d * d);

  const cupSurfaceAreaMM2 = areaBottom + areaCorner + areaWall + areaFlange;
  const blankDiameterMM = Math.sqrt((4 * cupSurfaceAreaMM2) / Math.PI);

  const totalDrawRatio = blankDiameterMM / d;
  const totalReductionPercent = (1 - d / blankDiameterMM) * 100;
  const feasibleInSingleDraw = totalDrawRatio <= mat.maxFirstDrawLdr + 1e-9;

  // Schedule draw + redraw stages
  const stages: DeepDrawStage[] = [];
  let currentD = blankDiameterMM;
  let stageNum = 1;
  while (currentD > d + 1e-9 && stageNum <= 12) {
    const maxRatio = stageNum === 1 ? mat.maxFirstDrawLdr : mat.maxRedrawRatio;
    const nextD = Math.max(d, currentD / maxRatio);
    const ratio = currentD / nextD;
    const redPct = (1 - nextD / currentD) * 100;
    // Kalpakjian Eq. 16.10 drawing force: F = pi * d_out * t * Su * (ratio - 0.7)
    const stageDrawForceN = Math.PI * nextD * t * mat.ultimateTensileMPa * Math.max(0.1, ratio - 0.7);
    const annealRecommendedBeforeStage = stageNum >= 3 || (stageNum === 2 && mat.strainHardeningN > 0.35);

    stages.push({
      stage: stageNum,
      inputDiameterMM: currentD,
      outputDiameterMM: nextD,
      drawRatio: ratio,
      reductionPercent: redPct,
      stageDrawForceN,
      annealRecommendedBeforeStage,
    });

    currentD = nextD;
    stageNum++;
  }

  // Shallow/sizing cup where blankDiameterMM <= d + 1e-9: emit one clean sizing stage (#3905).
  if (stages.length === 0) {
    const ratio = Math.max(1, blankDiameterMM / d);
    const redPct = Math.max(0, (1 - d / Math.max(d, blankDiameterMM)) * 100);
    const stageDrawForceN = Math.PI * d * t * mat.ultimateTensileMPa * Math.max(0.1, ratio - 0.7);
    stages.push({
      stage: 1,
      inputDiameterMM: blankDiameterMM,
      outputDiameterMM: d,
      drawRatio: ratio,
      reductionPercent: redPct,
      stageDrawForceN,
      annealRecommendedBeforeStage: false,
    });
  }

  const stage1 = stages[0];
  const maxPunchDrawForceN = Math.max(...stages.map((s) => s.stageDrawForceN));

  // Blank-holder force over unsupported flange annulus of stage 1
  const dDieInner = stage1.outputDiameterMM + 2 * rDie;
  const flangeHoldAreaMM2 = Math.max(0, 0.25 * Math.PI * (blankDiameterMM * blankDiameterMM - dDieInner * dDieInner));
  const pBhMPa = mat.blankHolderYieldFraction * mat.yieldStrengthMPa;
  const blankHolderForceN = pBhMPa * flangeHoldAreaMM2;

  const totalPressTonnageMetricTonnes = (maxPunchDrawForceN + blankHolderForceN) / 9806.65;
  const wallTearingForceLimitN = Math.PI * stage1.outputDiameterMM * t * mat.ultimateTensileMPa;
  const wallTearingSafetyFactor = stage1.stageDrawForceN > 1e-12
    ? wallTearingForceLimitN / stage1.stageDrawForceN
    : Infinity;

  return {
    materialName: mat.name,
    cupSurfaceAreaMM2,
    blankDiameterMM,
    totalDrawRatio,
    totalReductionPercent,
    allowableFirstDrawLdr: mat.maxFirstDrawLdr,
    feasibleInSingleDraw,
    stages,
    maxPunchDrawForceN,
    blankHolderForceN,
    totalPressTonnageMetricTonnes,
    wallTearingForceLimitN,
    wallTearingSafetyFactor,
  };
}
