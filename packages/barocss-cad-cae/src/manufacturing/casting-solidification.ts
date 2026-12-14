// #2394 Wave 23 Item 3: Metal Casting Solidification (Chvorinov), Modulus Riser & Gating Fill Designer

const GRAVITY = 9.80665;

export type CastingAlloyPreset =
  | 'a356-aluminum'
  | 'carbon-steel'
  | 'gray-iron'
  | 'ductile-iron'
  | 'bronze-c932';

export type RiserConfiguration = 'top-open' | 'side-blind' | 'top-insulated';
export type GatingMode = 'top-gated' | 'bottom-gated';

interface AlloyFoundryProps {
  readonly chvorinovConstantSCm2: number; // Sand mold baseline B in s/cm^2
  readonly shrinkageFraction: number; // Liquid-to-solid volumetric shrinkage
  readonly criticalIngateVelocityMs: number; // Campbell surface-turbulence limit
  readonly liquidDensityKgM3: number;
}

const ALLOY_PRESETS: Record<CastingAlloyPreset, AlloyFoundryProps> = {
  'a356-aluminum': {
    chvorinovConstantSCm2: 180,
    shrinkageFraction: 0.065,
    criticalIngateVelocityMs: 0.5,
    liquidDensityKgM3: 2400,
  },
  'carbon-steel': {
    chvorinovConstantSCm2: 260,
    shrinkageFraction: 0.045,
    criticalIngateVelocityMs: 0.8,
    liquidDensityKgM3: 7000,
  },
  'gray-iron': {
    chvorinovConstantSCm2: 210,
    shrinkageFraction: 0.015,
    criticalIngateVelocityMs: 0.9,
    liquidDensityKgM3: 6850,
  },
  'ductile-iron': {
    chvorinovConstantSCm2: 225,
    shrinkageFraction: 0.035,
    criticalIngateVelocityMs: 0.75,
    liquidDensityKgM3: 6900,
  },
  'bronze-c932': {
    chvorinovConstantSCm2: 240,
    shrinkageFraction: 0.055,
    criticalIngateVelocityMs: 0.6,
    liquidDensityKgM3: 8200,
  },
};

export interface CastingSolidificationRiserInput {
  /** Alloy preset for shrinkage, Chvorinov baseline, and critical velocity defaults. */
  readonly alloy: CastingAlloyPreset;
  /** Casting solid volume V_c in cm^3. */
  readonly castingVolumeCm3: number;
  /** Casting cooling surface area A_c in cm^2. */
  readonly castingSurfaceAreaCm2: number;
  /** Override Chvorinov mold constant B in s/cm^2 (default from alloy sand-mold preset). */
  readonly chvorinovConstantSCm2?: number;
  /** Chvorinov exponent n (default 2.0). */
  readonly chvorinovExponent?: number;
  /** Riser-to-casting modulus safety factor M_r / M_c (default 1.2). */
  readonly modulusSafetyFactor?: number;
  /** Riser configuration affecting active cooling surfaces (default 'top-open'). */
  readonly riserConfiguration?: RiserConfiguration;
  /** Cylindrical riser height-to-diameter ratio H/D (default 1.0). */
  readonly riserHeightToDiameter?: number;
  /** Usable feeding efficiency of riser volume (default 0.14 sand, 0.45 top-insulated). */
  readonly riserFeedEfficiency?: number;
}

export interface CastingSolidificationRiserResult {
  readonly castingModulusCm: number;
  readonly castingSolidificationTimeS: number;
  readonly targetRiserModulusCm: number;
  readonly riserDiameterCm: number;
  readonly riserHeightCm: number;
  readonly riserVolumeCm3: number;
  readonly riserModulusCm: number;
  readonly riserSolidificationTimeS: number;
  readonly freezingRatioX: number;
  readonly volumeRatioY: number;
  readonly shrinkageVolumeCm3: number;
  readonly availableFeedVolumeCm3: number;
  readonly feedVolumeSufficient: boolean;
  readonly castingYieldFraction: number;
  readonly governedBy: 'modulus' | 'feed-volume';
}

export interface CastingGatingFillInput {
  /** Alloy preset for critical velocity and density defaults. */
  readonly alloy: CastingAlloyPreset;
  /** Gating geometry ('top-gated' or 'bottom-gated'). */
  readonly gatingMode: GatingMode;
  /** Casting cavity volume V_c in cm^3. */
  readonly castingVolumeCm3: number;
  /** Total pouring head height h_t from pouring basin surface to ingate in mm. */
  readonly sprueHeadHeightMm: number;
  /** Casting cavity height h_c above ingate in mm (required for bottom-gated; must be < sprueHeadHeightMm). */
  readonly cavityHeightAboveGateMm?: number;
  /** Effective choke / ingate cross-sectional area A_g in mm^2. */
  readonly ingateAreaMm2: number;
  /** Gating friction/discharge coefficient c_d (default 0.75). */
  readonly dischargeCoeff?: number;
  /** Override Campbell critical laminar ingate velocity limit in m/s. */
  readonly criticalIngateVelocityMs?: number;
}

export interface CastingGatingFillResult {
  readonly initialIngateVelocityMs: number;
  readonly meanIngateVelocityMs: number;
  readonly fillTimeS: number;
  readonly pouringMassKg: number;
  readonly meanPouringRateKgS: number;
  readonly criticalIngateVelocityMs: number;
  readonly laminarFillSafe: boolean;
}

/**
 * Evaluates metal casting solidification via Chvorinov's Rule and sizes a cylindrical
 * top or side riser satisfying both directional modulus (M_r >= k_m * M_c) and
 * volumetric liquid-shrinkage feeding requirements.
 */
function resolveAlloyPreset(alloy: CastingAlloyPreset): AlloyFoundryProps {
  if (typeof alloy !== 'string' || !Object.prototype.hasOwnProperty.call(ALLOY_PRESETS, alloy)) {
    throw new RangeError(`Unsupported casting alloy preset: ${String(alloy)}`);
  }
  return ALLOY_PRESETS[alloy];
}

export function analyzeCastingSolidificationAndRiser(
  input: CastingSolidificationRiserInput,
): CastingSolidificationRiserResult {
  if (
    !Number.isFinite(input.castingVolumeCm3) ||
    !Number.isFinite(input.castingSurfaceAreaCm2) ||
    !(input.castingVolumeCm3 > 0) ||
    !(input.castingSurfaceAreaCm2 > 0)
  ) {
    throw new RangeError('castingVolumeCm3 and castingSurfaceAreaCm2 must be finite positive numbers.');
  }
  const preset = resolveAlloyPreset(input.alloy);
  const B = input.chvorinovConstantSCm2 ?? preset.chvorinovConstantSCm2;
  const n = input.chvorinovExponent ?? 2.0;
  const km = input.modulusSafetyFactor ?? 1.2;
  const config: RiserConfiguration = input.riserConfiguration ?? 'top-open';
  if (config !== 'top-open' && config !== 'side-blind' && config !== 'top-insulated') {
    throw new RangeError(`Unsupported riserConfiguration: ${String(config)}`);
  }
  const hd = input.riserHeightToDiameter ?? 1.0;
  const feedEff = input.riserFeedEfficiency ?? (config === 'top-insulated' ? 0.45 : 0.14);

  if (
    !Number.isFinite(B) ||
    !Number.isFinite(n) ||
    !Number.isFinite(km) ||
    !Number.isFinite(hd) ||
    !Number.isFinite(feedEff) ||
    !(B > 0) ||
    !(n > 0) ||
    !(km > 1.0) ||
    !(hd > 0) ||
    !(feedEff > 0 && feedEff < 1)
  ) {
    throw new RangeError('Invalid Chvorinov parameters, modulusSafetyFactor, riser H/D, or feed efficiency.');
  }

  const castingModulusCm = input.castingVolumeCm3 / input.castingSurfaceAreaCm2;
  const castingSolidificationTimeS = B * Math.pow(castingModulusCm, n);
  const targetRiserModulusCm = km * castingModulusCm;

  // Riser cooling surface area coefficient:
  // V_r = (pi/4) * hd * D^3
  // top-open (side + top cool):       A_r = pi*hd*D^2 + (pi/4)*D^2  => M_r = D * hd / (4*hd + 1)
  // side-blind (side + top + bottom): A_r = pi*hd*D^2 + (pi/2)*D^2  => M_r = D * hd / (4*hd + 2)
  // top-insulated (side only):        A_r = pi*hd*D^2               => M_r = D / 4
  const modulusFactor =
    config === 'top-open'
      ? (4 * hd + 1) / hd
      : config === 'side-blind'
        ? (4 * hd + 2) / hd
        : 4;

  const dFromModulus = targetRiserModulusCm * modulusFactor;

  const shrinkageVolumeCm3 = input.castingVolumeCm3 * preset.shrinkageFraction;
  const minRiserVolumeCm3 = shrinkageVolumeCm3 / feedEff;
  const dFromFeed = Math.cbrt((4 * minRiserVolumeCm3) / (Math.PI * hd));

  const governedBy: 'modulus' | 'feed-volume' =
    dFromFeed > dFromModulus ? 'feed-volume' : 'modulus';
  const riserDiameterCm = Math.max(dFromModulus, dFromFeed);
  const riserHeightCm = hd * riserDiameterCm;
  const riserVolumeCm3 = (Math.PI / 4) * riserDiameterCm * riserDiameterCm * riserHeightCm;
  const riserModulusCm = riserDiameterCm / modulusFactor;
  const riserSolidificationTimeS = B * Math.pow(riserModulusCm, n);

  const availableFeedVolumeCm3 = riserVolumeCm3 * feedEff;
  const freezingRatioX = riserModulusCm / castingModulusCm;
  const volumeRatioY = riserVolumeCm3 / input.castingVolumeCm3;
  const castingYieldFraction = input.castingVolumeCm3 / (input.castingVolumeCm3 + riserVolumeCm3);

  return {
    castingModulusCm,
    castingSolidificationTimeS,
    targetRiserModulusCm,
    riserDiameterCm,
    riserHeightCm,
    riserVolumeCm3,
    riserModulusCm,
    riserSolidificationTimeS,
    freezingRatioX,
    volumeRatioY,
    shrinkageVolumeCm3,
    availableFeedVolumeCm3,
    feedVolumeSufficient: availableFeedVolumeCm3 + 1e-9 >= shrinkageVolumeCm3,
    castingYieldFraction,
    governedBy,
  };
}

/**
 * Evaluates top-gated or bottom-gated metal casting mold fill duration, pouring rate,
 * and Campbell critical ingate velocity limit to prevent oxide-film entrainment.
 */
export function analyzeCastingGatingFill(
  input: CastingGatingFillInput,
): CastingGatingFillResult {
  if (
    !Number.isFinite(input.castingVolumeCm3) ||
    !Number.isFinite(input.sprueHeadHeightMm) ||
    !Number.isFinite(input.ingateAreaMm2) ||
    !(input.castingVolumeCm3 > 0) ||
    !(input.sprueHeadHeightMm > 0) ||
    !(input.ingateAreaMm2 > 0)
  ) {
    throw new RangeError('castingVolumeCm3, sprueHeadHeightMm, and ingateAreaMm2 must be finite positive numbers.');
  }
  if (input.gatingMode !== 'top-gated' && input.gatingMode !== 'bottom-gated') {
    throw new RangeError(`Unsupported gatingMode: ${String(input.gatingMode)}`);
  }
  const preset = resolveAlloyPreset(input.alloy);
  const cd = input.dischargeCoeff ?? 0.75;
  const vCrit = input.criticalIngateVelocityMs ?? preset.criticalIngateVelocityMs;
  if (!Number.isFinite(cd) || !(cd > 0 && cd <= 1)) {
    throw new RangeError('dischargeCoeff must be finite and in (0, 1].');
  }
  if (!Number.isFinite(vCrit) || !(vCrit > 0)) {
    throw new RangeError('criticalIngateVelocityMs must be a finite positive number.');
  }

  const vM3 = input.castingVolumeCm3 * 1e-6;
  const htM = input.sprueHeadHeightMm * 1e-3;
  const agM2 = input.ingateAreaMm2 * 1e-6;

  const initialIngateVelocityMs = cd * Math.sqrt(2 * GRAVITY * htM);
  let fillTimeS: number;

  if (input.gatingMode === 'top-gated') {
    fillTimeS = vM3 / (agM2 * initialIngateVelocityMs);
  } else {
    const hcMm = input.cavityHeightAboveGateMm ?? 0;
    const hcM = hcMm * 1e-3;
    if (!Number.isFinite(hcMm) || !(hcM > 0 && hcM < htM)) {
      throw new RangeError('For bottom-gated fill, require finite 0 < cavityHeightAboveGateMm < sprueHeadHeightMm.');
    }
    const meanMoldAreaM2 = vM3 / hcM;
    fillTimeS =
      ((2 * meanMoldAreaM2) / (agM2 * cd * Math.sqrt(2 * GRAVITY))) *
      (Math.sqrt(htM) - Math.sqrt(htM - hcM));
  }

  const meanIngateVelocityMs = vM3 / (agM2 * fillTimeS);
  const pouringMassKg = vM3 * preset.liquidDensityKgM3;
  const meanPouringRateKgS = pouringMassKg / fillTimeS;

  return {
    initialIngateVelocityMs,
    meanIngateVelocityMs,
    fillTimeS,
    pouringMassKg,
    meanPouringRateKgS,
    criticalIngateVelocityMs: vCrit,
    laminarFillSafe: initialIngateVelocityMs <= vCrit,
  };
}
