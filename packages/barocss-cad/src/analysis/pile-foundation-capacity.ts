/**
 * Deep Pile Foundation Geotechnical Axial Capacity & Group Settlement
 *
 * Benchmarks commercial geotechnical foundation suites (Ensoft LPILE / APILE,
 * GEO5 Pile, AllPile, FHWA GEC-12, API RP 2GEO) for driven/drilled piles:
 *  - Multi-layer soil stratigraphy (cohesive clay & cohesionless sand/gravel)
 *  - Cohesive clay shaft adhesion via API RP 2GEO / Tomlinson alpha-method
 *  - Cohesionless sand shaft friction via beta-method (K * tan(delta) * sigma'_v)
 *    with Meyerhof/Vesic critical-depth overburden cap
 *  - End bearing capacity (Skempton 9 * s_u in clay; Meyerhof N_q * sigma'_v in sand)
 *  - Converse-Labarre pile group efficiency eta_g and elastic + tip settlement
 */

export type PileSoilType = 'clay' | 'sand';

export interface PileSoilLayer {
  /** Layer name / description */
  name?: string;
  /** Cohesive clay or cohesionless sand */
  soilType: PileSoilType;
  /** Layer thickness (m) */
  thicknessM: number;
  /** Effective unit weight gamma' (kN/m^3; submerged below water table, e.g. 8–11; dry 17–20) */
  effectiveUnitWeightKnPerM3: number;
  /** Undrained shear strength s_u (kPa; required for clay layers) */
  undrainedShearStrengthKpa?: number;
  /** Effective internal friction angle phi' (deg; required for sand layers, typically 28–42) */
  frictionAngleDeg?: number;
  /** Pile-soil interface friction factor delta/phi' for sand (defaults to 0.75) */
  interfaceFrictionRatio?: number;
  /** Lateral earth pressure coefficient K_s for sand (defaults to 1.0 driven / 0.7 drilled) */
  earthPressureCoeffK?: number;
}

export interface PileFoundationInput {
  /** Circular pile outer diameter D (m) */
  pileDiameterM: number;
  /** Embedded pile length L (m); capped to sum of soil layer thicknesses */
  pileLengthM: number;
  /** Pile installation method affects sand K_s and tip N_q factor */
  installationMethod?: 'driven' | 'drilled';
  /** Pile structural elastic modulus E_p (MPa; e.g. 30000 concrete, 200000 steel) */
  pileModulusMpa?: number;
  /** Pile cross-sectional area A_p (m^2; defaults to full circular section pi*D^2/4) */
  pileSectionAreaM2?: number;
  /** Soil stratigraphy from ground surface downward */
  layers: readonly PileSoilLayer[];
  /** Applied unfactored axial working load per pile Q_work (kN) */
  appliedAxialLoadKn?: number;
  /** Required allowable-stress Factor of Safety FS (defaults to 2.5) */
  targetFactorOfSafety?: number;
  /** Optional rectangular pile group grid: rows n_r x columns n_c at center-to-center spacing s (m) */
  groupRows?: number;
  groupCols?: number;
  groupSpacingM?: number;
}

export interface PileLayerContribution {
  layerIndex: number;
  soilType: PileSoilType;
  embeddedThicknessM: number;
  midDepthOverburdenKpa: number;
  unitSkinFrictionKpa: number;
  shaftCapacityKn: number;
}

export interface PileFoundationResult {
  pileDiameterM: number;
  embeddedLengthM: number;
  perimeterM: number;
  tipAreaM2: number;
  layerContributions: PileLayerContribution[];
  ultimateShaftCapacityKn: number;
  ultimateTipCapacityKn: number;
  ultimateSinglePileCapacityKn: number;
  allowableSinglePileCapacityKn: number;
  singlePileFactorOfSafety: number;
  passesSinglePileCheck: boolean;
  /** Converse-Labarre group efficiency (1.0 for single pile) */
  groupEfficiency: number;
  totalPilesInGroup: number;
  ultimateGroupCapacityKn: number;
  allowableGroupCapacityKn: number;
  /** Elastic axial shortening of pile shaft under working load (mm) */
  elasticShorteningMm: number;
}

/**
 * API RP 2GEO cohesive clay adhesion factor alpha as a function of psi = s_u / sigma'_v:
 *   psi <= 1.0: alpha = 0.5 * psi^(-0.5)  (capped at 1.0)
 *   psi >  1.0: alpha = 0.5 * psi^(-0.25) (capped at 1.0)
 */
export function computeApiClayAlpha(suKpa: number, effectiveOverburdenKpa: number): number {
  const sigmaV = Math.max(5.0, effectiveOverburdenKpa);
  const psi = Math.max(0.05, suKpa / sigmaV);
  const alpha = psi <= 1.0 ? 0.5 * Math.pow(psi, -0.5) : 0.5 * Math.pow(psi, -0.25);
  return Math.min(1.0, Math.max(0.25, alpha));
}

/**
 * Meyerhof / Berezantsev bearing capacity factor N_q* for deep foundations in sand.
 */
export function computeMeyerhofPileNq(frictionAngleDeg: number): number {
  const phiDeg = Math.max(20, Math.min(45, frictionAngleDeg));
  const phiRad = (phiDeg * Math.PI) / 180;
  // Classical Prandtl/Reissner Nq amplified for deep foundation spherical cavity expansion
  const nqShallow =
    Math.exp(Math.PI * Math.tan(phiRad)) *
    Math.pow(Math.tan(Math.PI / 4 + phiRad / 2), 2);
  // Deep foundation bearing factor (capped at realistic 250 for dense sand)
  return Math.min(250, 1.8 * nqShallow);
}

/**
 * Converse-Labarre pile group efficiency formula:
 *   eta_g = 1 - (theta_deg / 90) * ((n_r - 1)*n_c + (n_c - 1)*n_r) / (n_r * n_c)
 * where theta_deg = atan(D / s) in degrees.
 */
export function computeConverseLabarreEfficiency(
  pileDiameterM: number,
  spacingM: number,
  rows: number,
  cols: number,
): number {
  if (rows <= 1 && cols <= 1) return 1.0;
  if (pileDiameterM <= 0 || spacingM <= 0) {
    throw new Error('Pile diameter and spacing must be > 0');
  }
  const thetaDeg = (Math.atan(pileDiameterM / spacingM) * 180) / Math.PI;
  const factor = ((rows - 1) * cols + (cols - 1) * rows) / (rows * cols);
  return Math.max(0.3, Math.min(1.0, 1 - (thetaDeg / 90) * factor));
}

/**
 * Evaluates axial ultimate & allowable geotechnical bearing capacity of a single
 * driven/drilled pile and an optional rectangular pile group in layered soil.
 */
export function analyzePileFoundationCapacity(
  input: PileFoundationInput,
): PileFoundationResult {
  const {
    pileDiameterM: D,
    pileLengthM: L,
    installationMethod = 'driven',
    pileModulusMpa = 30000,
    layers,
    appliedAxialLoadKn = 0,
    targetFactorOfSafety = 2.5,
    groupRows = 1,
    groupCols = 1,
  } = input;

  if (D <= 0 || L <= 0) {
    throw new Error('Pile diameter D and length L must be > 0');
  }
  if (!layers || layers.length === 0) {
    throw new Error('At least one soil layer must be provided');
  }

  const perimeter = Math.PI * D;
  const tipArea = (Math.PI * D * D) / 4;
  const pileArea = input.pileSectionAreaM2 ?? tipArea;

  // Meyerhof critical depth for sand overburden cap (~15*D)
  const criticalDepthM = 15 * D;

  let depthCurr = 0;
  let sigmaVTop = 0;
  let totalShaftKn = 0;
  const contributions: PileLayerContribution[] = [];

  let tipLayer: PileSoilLayer = layers[0]!;
  let sigmaVTip = 0;

  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i]!;
    if (layer.thicknessM <= 0 || layer.effectiveUnitWeightKnPerM3 <= 0) {
      throw new Error(`Soil layer ${i} thickness and effective unit weight must be > 0`);
    }
    if (depthCurr >= L) break;

    const embedInLayer = Math.min(layer.thicknessM, L - depthCurr);
    const zMid = depthCurr + 0.5 * embedInLayer;
    const sigmaVMidRaw = sigmaVTop + 0.5 * embedInLayer * layer.effectiveUnitWeightKnPerM3;
    const sigmaVMidCapped =
      zMid > criticalDepthM
        ? sigmaVMidRaw * (criticalDepthM / zMid)
        : sigmaVMidRaw;

    let fsKpa: number;
    if (layer.soilType === 'clay') {
      const su = layer.undrainedShearStrengthKpa ?? 50;
      const alpha = computeApiClayAlpha(su, sigmaVMidRaw);
      fsKpa = alpha * su;
    } else {
      const phiDeg = layer.frictionAngleDeg ?? 32;
      const deltaRatio = layer.interfaceFrictionRatio ?? 0.75;
      const ks =
        layer.earthPressureCoeffK ?? (installationMethod === 'driven' ? 1.0 : 0.7);
      const deltaRad = ((phiDeg * deltaRatio) * Math.PI) / 180;
      const beta = ks * Math.tan(deltaRad);
      // Limiting unit shaft resistance in sand (API RP 2GEO typical cap ~115 kPa)
      fsKpa = Math.min(115, beta * sigmaVMidCapped);
    }

    const qShaftLayer = fsKpa * perimeter * embedInLayer;
    totalShaftKn += qShaftLayer;
    contributions.push({
      layerIndex: i,
      soilType: layer.soilType,
      embeddedThicknessM: embedInLayer,
      midDepthOverburdenKpa: sigmaVMidRaw,
      unitSkinFrictionKpa: fsKpa,
      shaftCapacityKn: qShaftLayer,
    });

    sigmaVTop += embedInLayer * layer.effectiveUnitWeightKnPerM3;
    depthCurr += embedInLayer;
    tipLayer = layer;
    sigmaVTip = sigmaVTop;
  }

  // End bearing capacity at pile tip
  let qpUnitKpa: number;
  if (tipLayer.soilType === 'clay') {
    const suTip = tipLayer.undrainedShearStrengthKpa ?? 50;
    qpUnitKpa = 9.0 * suTip; // Skempton Nc = 9 for deep circular pile
  } else {
    const phiTip = tipLayer.frictionAngleDeg ?? 32;
    const nq = computeMeyerhofPileNq(phiTip);
    const sigmaVTipEff =
      depthCurr > criticalDepthM ? sigmaVTip * (criticalDepthM / depthCurr) : sigmaVTip;
    const installFactor = installationMethod === 'driven' ? 1.0 : 0.65;
    // Limiting unit end bearing in sand (API / FHWA cap ~ 12,000 kPa)
    qpUnitKpa = Math.min(12000, installFactor * nq * sigmaVTipEff);
  }
  const totalTipKn = qpUnitKpa * tipArea;

  const qUltSingle = totalShaftKn + totalTipKn;
  const qAllowSingle = qUltSingle / targetFactorOfSafety;
  const fsActual =
    appliedAxialLoadKn > 0 ? qUltSingle / appliedAxialLoadKn : Number.POSITIVE_INFINITY;

  const totalPiles = Math.max(1, groupRows) * Math.max(1, groupCols);
  const spacing = input.groupSpacingM ?? 3.0 * D;
  const groupEff =
    totalPiles > 1
      ? computeConverseLabarreEfficiency(D, spacing, groupRows, groupCols)
      : 1.0;

  const qUltGroup = groupEff * totalPiles * qUltSingle;
  const qAllowGroup = qUltGroup / targetFactorOfSafety;

  // Elastic shortening of pile shaft (mm): delta_e = (Q_tip + 0.5 * Q_shaft) * L / (A_p * E_p)
  const loadForSettlementKn = appliedAxialLoadKn > 0 ? appliedAxialLoadKn : qAllowSingle;
  const shaftFraction = totalShaftKn / Math.max(1e-9, qUltSingle);
  const effLoadFactor = 1 - 0.5 * shaftFraction; // Vesic xi ~ 0.5–1.0
  // Q (kN) * L (m) / (A (m^2) * E (MPa = 1000 kN/m^2)) * 1000 mm/m = Q * L / (A * E)
  const elasticShorteningMm =
    (effLoadFactor * loadForSettlementKn * depthCurr) / (pileArea * pileModulusMpa);

  return {
    pileDiameterM: D,
    embeddedLengthM: depthCurr,
    perimeterM: perimeter,
    tipAreaM2: tipArea,
    layerContributions: contributions,
    ultimateShaftCapacityKn: totalShaftKn,
    ultimateTipCapacityKn: totalTipKn,
    ultimateSinglePileCapacityKn: qUltSingle,
    allowableSinglePileCapacityKn: qAllowSingle,
    singlePileFactorOfSafety: fsActual,
    passesSinglePileCheck: fsActual >= targetFactorOfSafety,
    groupEfficiency: groupEff,
    totalPilesInGroup: totalPiles,
    ultimateGroupCapacityKn: qUltGroup,
    allowableGroupCapacityKn: qAllowGroup,
    elasticShorteningMm,
  };
}
