/**
 * Industrial Decanter & Disk-Stack Centrifuge Sedimentation — Ambler Sigma-Theory (Σ)
 *
 * Benchmarks solid-liquid separation CAE tools (Alfa Laval, GEA Westfalia, Aspen Plus Centrifuge)
 * with Ambler Sigma-Theory centrifugal sedimentation and rotating bowl structural mechanics:
 *  - Relative Centrifugal Force RCF = omega^2 * r / g
 *  - Equivalent settling area Sigma (m^2) for:
 *    - Tubular bowl centrifuge: Sigma = (pi * L * omega^2 / g) * (r2^2 - r1^2) / ln(2*r2^2 / (r2^2 + r1^2))
 *    - Solid-bowl decanter centrifuge: Sigma = (2 * pi * L_eff * omega^2 / g) * (0.75 * r2^2 + 0.25 * r1^2)
 *    - Disk-stack clarifier: Sigma = (2 * pi * N * omega^2 / (3 * g * tan(theta))) * (r_o^3 - r_i^3)
 *  - Stokes settling velocity v_g, critical 50% cut-point particle diameter d_50,
 *    and throughput-to-sigma ratio Q / Sigma (scale-up invariant!)
 *  - Rotating cylindrical bowl centrifugal hoop stress (self-weight + hydrostatic liquid pressure)
 */

export type CentrifugeGeometry =
  | {
      readonly kind: 'tubular';
      /** Bowl inner wall radius r_2 (mm). */
      readonly bowlRadiusMM: number;
      /** Liquid free-surface pond inner radius r_1 (mm, < bowlRadiusMM). */
      readonly pondRadiusMM: number;
      /** Clarifying bowl length L (mm). */
      readonly bowlLengthMM: number;
    }
  | {
      readonly kind: 'decanter';
      /** Bowl inner wall radius r_2 (mm). */
      readonly bowlRadiusMM: number;
      /** Liquid pond radius r_1 (mm, < bowlRadiusMM). */
      readonly pondRadiusMM: number;
      /** Cylindrical clarifying length L_cyl (mm). */
      readonly cylindricalLengthMM: number;
      /** Conical beach submerged length L_cone (mm, defaults to 0). */
      readonly conicalLengthMM?: number;
    }
  | {
      readonly kind: 'disk-stack';
      /** Number of conical disks N. */
      readonly diskCount: number;
      /** Disk outer radius r_o (mm). */
      readonly diskOuterRadiusMM: number;
      /** Disk inner radius r_i (mm, < diskOuterRadiusMM). */
      readonly diskInnerRadiusMM: number;
      /** Disk cone half-angle theta measured from rotation axis (degrees, typically 35 - 50 deg). */
      readonly diskHalfAngleDeg: number;
      /** Optional disk efficiency factor (defaults to 0.50 per industrial Alfa Laval practice). */
      readonly diskEfficiency?: number;
    };

export interface CentrifugeInput {
  readonly geometry: CentrifugeGeometry;
  /** Bowl rotational speed (RPM). */
  readonly speedRpm: number;
  /** Feed volumetric flow rate Q (m^3/hr). */
  readonly feedFlowM3PerHr: number;
  /** Solid particle density rho_p (kg/m^3). */
  readonly particleDensityKgPerM3: number;
  /** Continuous liquid density rho_l (kg/m^3). */
  readonly liquidDensityKgPerM3: number;
  /** Liquid dynamic viscosity mu_l (Pa*s, e.g. 0.001 water at 20 C). */
  readonly liquidViscosityPaS: number;
  /** Optional target particle diameter (micrometers) to evaluate fractional capture efficiency. */
  readonly targetParticleDiameterUm?: number;
  /** Optional bowl shell structural stress check parameters. */
  readonly bowlWallThicknessMM?: number;
  readonly bowlMetalDensityKgPerM3?: number;
  readonly bowlAllowableStressMPa?: number;
  readonly gravityMPerS2?: number;
}

export interface CentrifugeResult {
  readonly angularVelocityRadPerS: number;
  readonly outerRadiusMM: number;
  /** Peak relative centrifugal force RCF at outer radius (multiples of g). */
  readonly rcfAtBowlWallG: number;
  /** Ambler equivalent settling area Sigma (m^2). */
  readonly sigmaAreaM2: number;
  /** Scale-up settling parameter Q / Sigma (m/s). */
  readonly qOverSigmaMPerS: number;
  /** 50% cut-point Stokes particle diameter d_50 (micrometers). */
  readonly cutDiameterD50Um: number;
  /** 100% theoretical Stokes capture diameter d_100 = sqrt(2) * d_50 (micrometers). */
  readonly completeCaptureDiameterD100Um: number;
  /** Fractional capture efficiency for targetParticleDiameterUm (null if not supplied). */
  readonly targetParticleRecovery: number | null;
  /** Rotating thin-wall bowl centrifugal + liquid hydrostatic hoop stress (MPa, if wallThicknessMM given). */
  readonly bowlHoopStressMPa: number | null;
  readonly bowlStressSafetyFactor: number | null;
}

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

/**
 * Evaluates industrial centrifuge Sigma-factor, RCF g-force, Stokes cut-point d_50,
 * scale-up Q/Sigma, and rotating bowl hoop stress.
 */
export function analyzeCentrifugeSedimentation(input: CentrifugeInput): CentrifugeResult {
  assertPositive(input.speedRpm, 'speedRpm');
  assertPositive(input.feedFlowM3PerHr, 'feedFlowM3PerHr');
  assertPositive(input.particleDensityKgPerM3, 'particleDensityKgPerM3');
  assertPositive(input.liquidDensityKgPerM3, 'liquidDensityKgPerM3');
  assertPositive(input.liquidViscosityPaS, 'liquidViscosityPaS');

  const deltaRho = Math.abs(input.particleDensityKgPerM3 - input.liquidDensityKgPerM3);
  if (deltaRho <= 1e-6) {
    throw new Error('particleDensityKgPerM3 must differ from liquidDensityKgPerM3 for centrifugal separation');
  }

  const g = input.gravityMPerS2 ?? 9.80665;
  assertPositive(g, 'gravityMPerS2');

  const omega = (2 * Math.PI * input.speedRpm) / 60;
  const omegaSq = omega * omega;

  let sigmaAreaM2: number;
  let outerRadiusM: number;
  let pondRadiusM: number;

  if (input.geometry.kind === 'tubular') {
    assertPositive(input.geometry.bowlRadiusMM, 'bowlRadiusMM');
    assertPositive(input.geometry.pondRadiusMM, 'pondRadiusMM');
    assertPositive(input.geometry.bowlLengthMM, 'bowlLengthMM');
    if (input.geometry.pondRadiusMM >= input.geometry.bowlRadiusMM) {
      throw new Error('pondRadiusMM must be strictly less than bowlRadiusMM');
    }
    const r2 = input.geometry.bowlRadiusMM * 1e-3;
    const r1 = input.geometry.pondRadiusMM * 1e-3;
    const L = input.geometry.bowlLengthMM * 1e-3;
    outerRadiusM = r2;
    pondRadiusM = r1;
    // Exact Ambler tubular centrifuge Sigma:
    sigmaAreaM2 =
      ((Math.PI * L * omegaSq) / g) *
      ((r2 * r2 - r1 * r1) / Math.log((2 * r2 * r2) / (r2 * r2 + r1 * r1)));
  } else if (input.geometry.kind === 'decanter') {
    assertPositive(input.geometry.bowlRadiusMM, 'bowlRadiusMM');
    assertPositive(input.geometry.pondRadiusMM, 'pondRadiusMM');
    assertPositive(input.geometry.cylindricalLengthMM, 'cylindricalLengthMM');
    if (input.geometry.pondRadiusMM >= input.geometry.bowlRadiusMM) {
      throw new Error('pondRadiusMM must be strictly less than bowlRadiusMM');
    }
    const r2 = input.geometry.bowlRadiusMM * 1e-3;
    const r1 = input.geometry.pondRadiusMM * 1e-3;
    const lCyl = input.geometry.cylindricalLengthMM * 1e-3;
    const lCone = (input.geometry.conicalLengthMM ?? 0) * 1e-3;
    outerRadiusM = r2;
    pondRadiusM = r1;
    // Ambler decanter Sigma (cylindrical + conical submerged clarification zones):
    const sigCyl = ((2 * Math.PI * lCyl * omegaSq) / g) * (0.75 * r2 * r2 + 0.25 * r1 * r1);
    const sigCone =
      ((2 * Math.PI * lCone * omegaSq) / g) * ((r2 * r2 + 3 * r2 * r1 + 4 * r1 * r1) / 8);
    sigmaAreaM2 = sigCyl + sigCone;
  } else {
    if (!Number.isInteger(input.geometry.diskCount) || input.geometry.diskCount < 1) {
      throw new Error('diskCount must be a positive integer');
    }
    assertPositive(input.geometry.diskOuterRadiusMM, 'diskOuterRadiusMM');
    assertPositive(input.geometry.diskInnerRadiusMM, 'diskInnerRadiusMM');
    if (input.geometry.diskInnerRadiusMM >= input.geometry.diskOuterRadiusMM) {
      throw new Error('diskInnerRadiusMM must be strictly less than diskOuterRadiusMM');
    }
    if (input.geometry.diskHalfAngleDeg <= 5 || input.geometry.diskHalfAngleDeg >= 85) {
      throw new Error('diskHalfAngleDeg must be in (5, 85) degrees');
    }
    const eff = input.geometry.diskEfficiency ?? 0.5;
    if (!Number.isFinite(eff) || eff <= 0 || eff > 1) {
      throw new Error('diskEfficiency must be in (0, 1]');
    }
    const ro = input.geometry.diskOuterRadiusMM * 1e-3;
    const ri = input.geometry.diskInnerRadiusMM * 1e-3;
    const tanTheta = Math.tan((input.geometry.diskHalfAngleDeg * Math.PI) / 180);
    outerRadiusM = ro;
    pondRadiusM = ri;
    // Ambler disk-stack Sigma = eff * (2*pi*N*omega^2 / (3*g*tan(theta))) * (ro^3 - ri^3)
    sigmaAreaM2 =
      eff *
      ((2 * Math.PI * input.geometry.diskCount * omegaSq) / (3 * g * tanTheta)) *
      (Math.pow(ro, 3) - Math.pow(ri, 3));
  }

  const rcfAtBowlWallG = (omegaSq * outerRadiusM) / g;
  const qM3PerS = input.feedFlowM3PerHr / 3600;
  const qOverSigmaMPerS = qM3PerS / sigmaAreaM2;

  // Ambler Sigma theory: Q / Sigma = 2 * v_g(d_50) = 2 * (deltaRho * g * d_50^2) / (18 * mu)
  // => d_50 = sqrt((9 * mu * Q) / (deltaRho * g * Sigma))
  const d50M = Math.sqrt((9 * input.liquidViscosityPaS * qOverSigmaMPerS) / (deltaRho * g));
  const cutDiameterD50Um = d50M * 1e6;
  const completeCaptureDiameterD100Um = Math.SQRT2 * cutDiameterD50Um;

  let targetParticleRecovery: number | null = null;
  if (input.targetParticleDiameterUm !== undefined) {
    assertPositive(input.targetParticleDiameterUm, 'targetParticleDiameterUm');
    // Stokes settling fraction proportional to (d / d_100)^2 = 0.5 * (d / d_50)^2, capped at 1.0
    targetParticleRecovery = Math.min(
      1.0,
      0.5 * Math.pow(input.targetParticleDiameterUm / cutDiameterD50Um, 2),
    );
  }

  let bowlHoopStressMPa: number | null = null;
  let bowlStressSafetyFactor: number | null = null;
  if (input.bowlWallThicknessMM !== undefined) {
    assertPositive(input.bowlWallThicknessMM, 'bowlWallThicknessMM');
    const rhoMetal = input.bowlMetalDensityKgPerM3 ?? 7900; // 316L/duplex stainless steel
    assertPositive(rhoMetal, 'bowlMetalDensityKgPerM3');
    const tM = input.bowlWallThicknessMM * 1e-3;
    // Self-centrifugal rotating ring hoop stress: sigma_self = rho_m * omega^2 * R^2
    const selfStressPa = rhoMetal * omegaSq * outerRadiusM * outerRadiusM;
    // Centrifugal liquid pressure at wall: p_liq = 0.5 * rho_l * omega^2 * (r2^2 - r1^2)
    // Thin-wall hoop stress from liquid: sigma_liq = p_liq * R / t
    const pLiqPa =
      0.5 * input.liquidDensityKgPerM3 * omegaSq * (outerRadiusM * outerRadiusM - pondRadiusM * pondRadiusM);
    const liqStressPa = (pLiqPa * outerRadiusM) / tM;
    bowlHoopStressMPa = (selfStressPa + liqStressPa) * 1e-6;
    if (input.bowlAllowableStressMPa !== undefined) {
      assertPositive(input.bowlAllowableStressMPa, 'bowlAllowableStressMPa');
      bowlStressSafetyFactor = input.bowlAllowableStressMPa / bowlHoopStressMPa;
    }
  }

  return {
    angularVelocityRadPerS: omega,
    outerRadiusMM: outerRadiusM * 1e3,
    rcfAtBowlWallG,
    sigmaAreaM2,
    qOverSigmaMPerS,
    cutDiameterD50Um,
    completeCaptureDiameterD100Um,
    targetParticleRecovery,
    bowlHoopStressMPa,
    bowlStressSafetyFactor,
  };
}
