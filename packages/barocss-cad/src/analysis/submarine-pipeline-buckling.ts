/**
 * Offshore Subsea Pipeline External Collapse, Buckle Propagation & On-Bottom Stability
 *
 * Benchmarks commercial subsea pipeline CAE suites (OrcaFlex, DNV-ST-F101,
 * DNV-RP-F109, SAGE Profile) for deepwater and shallow-water steel pipelines:
 *  - DNV-ST-F101 elastic collapse pressure P_el, plastic yield pressure P_p,
 *    and combined ovality-governed external collapse pressure P_c
 *  - Empirical buckle propagation pressure P_pr = 35 * SMYS * (t / D)^2.5 (DNV-ST-F101)
 *  - Hydrodynamic wave + current Morison drag F_D and lift F_L forces on seabed
 *  - Lateral on-bottom stability Factor of Safety against sliding (DNV-RP-F109 absolute
 *    static stability) and minimum required concrete weight coating (CWC) thickness
 */

export interface SubseaPipelineInput {
  /** Steel pipe nominal outer diameter D (mm) */
  outerDiameterMm: number;
  /** Steel pipe wall thickness t (mm) */
  wallThicknessMm: number;
  /** Steel Specified Minimum Yield Strength SMYS (MPa; e.g. 450 MPa API 5L X65) */
  yieldStrengthMpa: number;
  /** Steel elastic modulus E (MPa; defaults to 207000 MPa) */
  elasticModulusMpa?: number;
  /** Steel Poisson's ratio nu (defaults to 0.30) */
  poissonRatio?: number;
  /** Initial pipe fabrication ovality f_0 = (D_max - D_min)/D (defaults to 0.005 = 0.5%) */
  ovality?: number;
  /** Water depth H (m) */
  waterDepthM: number;
  /** Seawater density rho_w (kg/m^3; defaults to 1025 kg/m^3) */
  seawaterDensityKgPerM3?: number;
  /** Internal fluid density rho_int (kg/m^3; 0 for empty installation, 850 crude, 150 gas; defaults to 0) */
  internalFluidDensityKgPerM3?: number;
  /** Concrete weight coating (CWC) thickness t_cwc (mm; defaults to 0) */
  concreteCoatingThicknessMm?: number;
  /** Concrete coating density rho_cwc (kg/m^3; defaults to 3040 heavy iron-ore concrete) */
  concreteDensityKgPerM3?: number;
  /** Near-seabed combined steady current + wave orbital velocity U_tot (m/s; defaults to 1.0 m/s) */
  seabedWaterVelocityMPerS?: number;
  /** Hydrodynamic drag coefficient C_D (defaults to 0.70) */
  dragCoeffCD?: number;
  /** Hydrodynamic lift coefficient C_L (defaults to 0.90) */
  liftCoeffCL?: number;
  /** Pipe-seabed Coulomb friction coefficient mu_soil (sand ~0.6, clay ~0.25; defaults to 0.6) */
  seabedFrictionCoeff?: number;
  /** Target lateral on-bottom stability safety factor (defaults to 1.1) */
  targetStabilitySafetyFactor?: number;
}

export interface SubseaPipelineResult {
  diameterToThicknessRatio: number;
  externalHydrostaticPressureMpa: number;
  elasticCollapsePressureMpa: number;
  plasticCollapsePressureMpa: number;
  dnvCollapsePressureMpa: number;
  bucklePropagationPressureMpa: number;
  collapseSafetyFactor: number;
  propagationSafetyFactor: number;
  passesCollapseCheck: boolean;
  requiresBuckleArrestors: boolean;
  totalOuterDiameterWithCoatingMm: number;
  submergedWeightNPerM: number;
  hydrodynamicDragForceNPerM: number;
  hydrodynamicLiftForceNPerM: number;
  onBottomStabilitySafetyFactor: number;
  passesOnBottomStability: boolean;
  /** Required concrete weight coating thickness to meet target stability SF (mm; 0 if bare pipe passes) */
  requiredConcreteCoatingMm: number;
}

const G0 = 9.80665;
const STEEL_DENSITY = 7850; // kg/m^3

/**
 * Solves the exact DNV-ST-F101 Section 5.4.4 cubic collapse equation for P_c:
 *   (P_c - P_el) * (P_c^2 - P_p^2) = P_c * P_el * P_p * f_0 * (D / t)
 * via bisection on (0, min(P_el, P_p)).
 */
export function solveDnvExternalCollapsePressure(
  pelMpa: number,
  ppMpa: number,
  ovality: number,
  dOverT: number,
): number {
  const rhsCoeff = pelMpa * ppMpa * ovality * dOverT;
  const f = (pc: number): number =>
    (pc - pelMpa) * (pc * pc - ppMpa * ppMpa) - pc * rhsCoeff;

  // At pc = 0: f(0) = pel * pp^2 > 0; at pc = min(pel, pp): f <= -pc*rhsCoeff < 0
  let lo = 0;
  let hi = Math.min(pelMpa, ppMpa);
  for (let iter = 0; iter < 60; iter++) {
    const mid = 0.5 * (lo + hi);
    if (f(mid) > 0) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return 0.5 * (lo + hi);
}

/**
 * Evaluates a subsea offshore steel pipeline for DNV-ST-F101 external collapse,
 * buckle propagation, hydrodynamic Morison drag/lift, on-bottom stability, and
 * concrete weight coating (CWC) thickness.
 */
export function analyzeSubseaPipeline(
  input: SubseaPipelineInput,
): SubseaPipelineResult {
  const {
    outerDiameterMm: D,
    wallThicknessMm: t,
    yieldStrengthMpa: smys,
    elasticModulusMpa: E = 207000,
    poissonRatio: nu = 0.3,
    ovality: f0 = 0.005,
    waterDepthM: H,
    seawaterDensityKgPerM3: rhoW = 1025,
    internalFluidDensityKgPerM3: rhoInt = 0,
    concreteCoatingThicknessMm: tCwc = 0,
    concreteDensityKgPerM3: rhoCwc = 3040,
    seabedWaterVelocityMPerS: U = 1.0,
    dragCoeffCD: cd = 0.7,
    liftCoeffCL: cl = 0.9,
    seabedFrictionCoeff: muSoil = 0.6,
    targetStabilitySafetyFactor: targetSF = 1.1,
  } = input;

  if (D <= 0 || t <= 0 || t >= D / 2 || smys <= 0 || H <= 0) {
    throw new Error('Pipeline diameter, wall thickness, SMYS, and water depth must be valid');
  }

  const dOverT = D / t;
  const pExtMpa = (rhoW * G0 * H) / 1e6;

  // DNV-ST-F101 Elastic & Plastic Collapse Pressures (MPa)
  const pElMpa = (2 * E * Math.pow(t / D, 3)) / (1 - nu * nu);
  const pPMpa = 2 * smys * (t / D);
  const pCollapseMpa = solveDnvExternalCollapsePressure(pElMpa, pPMpa, f0, dOverT);

  // DNV-ST-F101 Buckle Propagation Pressure (MPa): P_pr = 35 * SMYS * (t/D)^2.5 (alpha_fab = 1)
  const pPropMpa = 35 * smys * Math.pow(t / D, 2.5);

  const collapseSF = pCollapseMpa / pExtMpa;
  const propSF = pPropMpa / pExtMpa;

  // Helper to compute submerged weight & stability SF for any concrete coating thickness (mm)
  const evalStability = (cwcMm: number) => {
    const dInM = (D - 2 * t) / 1000;
    const dSteelM = D / 1000;
    const dTotM = (D + 2 * cwcMm) / 1000;

    const aSteel = (Math.PI / 4) * (dSteelM * dSteelM - dInM * dInM);
    const aInt = (Math.PI / 4) * dInM * dInM;
    const aCwc = (Math.PI / 4) * (dTotM * dTotM - dSteelM * dSteelM);
    const aDisp = (Math.PI / 4) * dTotM * dTotM;

    const wSubNPerM =
      (aSteel * STEEL_DENSITY + aInt * rhoInt + aCwc * rhoCwc - aDisp * rhoW) * G0;
    const qHydro = 0.5 * rhoW * U * U * dTotM;
    const fDrag = cd * qHydro;
    const fLift = cl * qHydro;
    const sf =
      fDrag > 1e-9
        ? (muSoil * Math.max(0, wSubNPerM - fLift)) / fDrag
        : wSubNPerM > 0
          ? Number.POSITIVE_INFINITY
          : 0;
    return { dTotMm: dTotM * 1000, wSubNPerM, fDrag, fLift, sf };
  };

  const curr = evalStability(tCwc);

  // Determine minimum required concrete coating thickness (0..250 mm) if bare/current pipe fails
  let reqCwcMm = 0;
  if (evalStability(0).sf < targetSF) {
    let lo = 0;
    let hi = 250;
    for (let i = 0; i < 40; i++) {
      const mid = 0.5 * (lo + hi);
      if (evalStability(mid).sf >= targetSF) {
        hi = mid;
      } else {
        lo = mid;
      }
    }
    reqCwcMm = hi;
  }

  return {
    diameterToThicknessRatio: dOverT,
    externalHydrostaticPressureMpa: pExtMpa,
    elasticCollapsePressureMpa: pElMpa,
    plasticCollapsePressureMpa: pPMpa,
    dnvCollapsePressureMpa: pCollapseMpa,
    bucklePropagationPressureMpa: pPropMpa,
    collapseSafetyFactor: collapseSF,
    propagationSafetyFactor: propSF,
    passesCollapseCheck: collapseSF >= 1.25,
    requiresBuckleArrestors: propSF < 1.15,
    totalOuterDiameterWithCoatingMm: curr.dTotMm,
    submergedWeightNPerM: curr.wSubNPerM,
    hydrodynamicDragForceNPerM: curr.fDrag,
    hydrodynamicLiftForceNPerM: curr.fLift,
    onBottomStabilitySafetyFactor: curr.sf,
    passesOnBottomStability: curr.sf >= targetSF,
    requiredConcreteCoatingMm: reqCwcMm,
  };
}
