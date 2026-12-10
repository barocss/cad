/**
 * Long-Span Bridge Aerodynamic Flutter, Static Divergence & Scruton Number
 *
 * Benchmarks commercial cable-stayed & suspension bridge aeroelastic CAE suites
 * (Bentley RM Bridge, MIDAS Civil, SOFiSTiK, Simiu & Scanlan Wind Effects on Structures):
 *  - Selberg (1961) empirical coupled vertical-torsional critical flutter wind speed U_f
 *  - Aerodynamic torsional static divergence wind speed U_div = sqrt(2*K_theta / (rho*B^2*dC_M/dalpha))
 *  - Scruton mass-damping stability parameter Sc = 2 * m * delta_s / (rho * B^2)
 *  - Reduced frequency / reduced velocity U_r = U / (f_t * B) & frequency ratio gamma_w = f_t / f_h
 *  - Code design flutter check wind speed safety factor (AASHTO / Eurocode / Honshu-Shikoku)
 */

export interface BridgeFlutterInput {
  /** Bridge deck total width B (m; e.g. 25–35 m) */
  deckWidthM: number;
  /** Bridge deck mass per unit span length m (kg/m; e.g. 18000–28000 kg/m) */
  deckMassKgPerM: number;
  /** Bridge deck mass polar moment of inertia per unit length I_m (kg*m^2/m) */
  polarInertiaKgM2PerM: number;
  /** Fundamental vertical bending (heaving) natural frequency f_h (Hz; e.g. 0.10–0.35 Hz) */
  verticalFreqHz: number;
  /** Fundamental torsional natural frequency f_t (Hz; must exceed f_h for Selberg flutter) */
  torsionalFreqHz: number;
  /** Structural logarithmic decrement of damping delta_s (= 2*pi*zeta; defaults to 0.03 = ~0.5% damping) */
  structuralLogDecrement?: number;
  /** Aerodynamic pitching moment slope dC_M / d(alpha) (per radian; flat plate = pi/2 ≈ 1.57; bluff box ~ 0.8–1.2; defaults to 1.0) */
  momentSlopePerRad?: number;
  /** Air mass density rho (kg/m^3; defaults to 1.225 kg/m^3) */
  airDensityKgPerM3?: number;
  /** Design extreme flutter check wind speed at deck elevation U_design (m/s; e.g. 60–75 m/s) */
  designFlutterCheckSpeedMPerS: number;
  /** Section bluffness factor eta_s reducing ideal flat-plate Selberg flutter (0.65–1.0; streamlined box ~ 0.90, truss ~ 0.70; defaults to 0.88) */
  sectionFlutterFactor?: number;
}

export interface BridgeFlutterResult {
  massRadiusOfGyrationRM: number;
  frequencyRatioFtOverFh: number;
  massRatioMu: number;
  scrutonNumber: number;
  /** Ideal flat-plate Selberg critical flutter wind speed U_f,plate (m/s) */
  selbergFlatPlateFlutterSpeedMPerS: number;
  /** Section-adjusted critical flutter wind speed U_f (m/s) */
  criticalFlutterSpeedMPerS: number;
  /** Critical torsional static divergence wind speed U_div (m/s) */
  staticDivergenceSpeedMPerS: number;
  /** Governing aerodynamic instability speed min(U_f, U_div) (m/s) */
  governingCriticalSpeedMPerS: number;
  governingInstabilityMode: 'coupled-flutter' | 'torsional-divergence';
  reducedFlutterVelocity: number;
  flutterSafetyFactor: number;
  passesFlutterCheck: boolean;
}

/**
 * Selberg (1961) coupled bending-torsion critical flutter wind speed for a flat-plate bridge deck:
 *   U_f = 3.71 * f_t * B * sqrt( (m * r) / (rho * B^3) * (1 - (f_h / f_t)^2) )
 * where r = sqrt(I_m / m) is the polar radius of gyration.
 */
export function computeSelbergFlutterSpeed(
  deckWidthM: number,
  deckMassKgPerM: number,
  polarInertiaKgM2PerM: number,
  verticalFreqHz: number,
  torsionalFreqHz: number,
  airDensityKgPerM3 = 1.225,
): number {
  if (torsionalFreqHz <= verticalFreqHz) {
    return 0;
  }
  const r = Math.sqrt(polarInertiaKgM2PerM / deckMassKgPerM);
  const freqTerm = 1 - Math.pow(verticalFreqHz / torsionalFreqHz, 2);
  const massTerm = (deckMassKgPerM * r) / (airDensityKgPerM3 * Math.pow(deckWidthM, 3));
  return 3.71 * torsionalFreqHz * deckWidthM * Math.sqrt(massTerm * freqTerm);
}

/**
 * Evaluates long-span bridge aerodynamic stability: Selberg coupled flutter speed,
 * aerodynamic static torsional divergence speed, Scruton number, and design margin.
 */
export function analyzeBridgeAerodynamicFlutter(
  input: BridgeFlutterInput,
): BridgeFlutterResult {
  const {
    deckWidthM: B,
    deckMassKgPerM: m,
    polarInertiaKgM2PerM: Im,
    verticalFreqHz: fh,
    torsionalFreqHz: ft,
    structuralLogDecrement: deltaS = 0.03,
    momentSlopePerRad: dCmDa = 1.0,
    airDensityKgPerM3: rho = 1.225,
    designFlutterCheckSpeedMPerS: uDesign,
    sectionFlutterFactor: etaS = 0.88,
  } = input;

  if (B <= 0 || m <= 0 || Im <= 0 || fh <= 0 || ft <= 0 || uDesign <= 0) {
    throw new Error('Bridge deck geometry, mass/inertia, frequencies, and wind speed must be > 0');
  }

  const r = Math.sqrt(Im / m);
  const freqRatio = ft / fh;
  const massRatio = m / (rho * B * B);
  const scruton = (2 * m * deltaS) / (rho * B * B);

  const uPlate = computeSelbergFlutterSpeed(B, m, Im, fh, ft, rho);
  const uFlutter = etaS * uPlate;

  // Torsional stiffness per unit span K_theta = I_m * (2 * pi * f_t)^2
  const omegaT = 2 * Math.PI * ft;
  const kTheta = Im * omegaT * omegaT;
  // Aerodynamic static divergence: 0.5 * rho * U_div^2 * B^2 * dC_M/dalpha = K_theta
  const uDiv = Math.sqrt((2 * kTheta) / (rho * B * B * Math.max(0.05, dCmDa)));

  const uGov = Math.min(uFlutter, uDiv);
  const mode: 'coupled-flutter' | 'torsional-divergence' =
    uFlutter <= uDiv ? 'coupled-flutter' : 'torsional-divergence';

  const uRed = uFlutter / (ft * B);
  const sf = uGov / uDesign;

  return {
    massRadiusOfGyrationRM: r,
    frequencyRatioFtOverFh: freqRatio,
    massRatioMu: massRatio,
    scrutonNumber: scruton,
    selbergFlatPlateFlutterSpeedMPerS: uPlate,
    criticalFlutterSpeedMPerS: uFlutter,
    staticDivergenceSpeedMPerS: uDiv,
    governingCriticalSpeedMPerS: uGov,
    governingInstabilityMode: mode,
    reducedFlutterVelocity: uRed,
    flutterSafetyFactor: sf,
    passesFlutterCheck: sf >= 1.2, // Standard >= 1.20 aerodynamic stability check margin
  };
}
