// Wave 11 Item 3 (#2313): Hertzian 3D Elastic Contact Mechanics (Point, Line & Crossed-Cylinder
// Elliptical Contact with Subsurface Shear/von Mises Profile) & Multi-Plate Clutch / Disc Brake
// Torque & Adiabatic Braking Thermal Energy Analyzer.
//
// Benchmarks KISSsoft, Autodesk Inventor Design Accelerator (Brakes/Clutches), Johnson Contact Mechanics & Shigley Ch. 3 & 16.

export type HertzianContactGeometryKind =
  | 'sphere-on-plane'
  | 'sphere-on-sphere'
  | 'cylinder-on-plane'
  | 'parallel-cylinders'
  | 'crossed-cylinders';

export interface HertzMaterialSpec {
  readonly name?: string;
  /** Elastic modulus E in MPa. */
  readonly elasticModulusMPa: number;
  /** Poisson's ratio nu. */
  readonly poissonsRatio: number;
  /** Optional yield strength Sy in MPa for subsurface von Mises yield check. */
  readonly yieldStrengthMPa?: number;
}

export interface HertzianContactSpec {
  readonly geometry: HertzianContactGeometryKind;
  /** Normal contact load F in N (> 0). */
  readonly normalLoadN: number;
  /** Radius of body 1 in mm (> 0). */
  readonly radius1MM: number;
  /**
   * Radius of body 2 in mm (ignored for '*-on-plane'; positive = convex external,
   * negative = concave internal socket/bore with |R2| > R1).
   */
  readonly radius2MM?: number;
  /** Contact line length L in mm (required for 'cylinder-on-plane' & 'parallel-cylinders'). */
  readonly contactLengthMM?: number;
  /** Crossing angle gamma in degrees between cylinder axes for 'crossed-cylinders' (default: 90 deg). */
  readonly crossingAngleDeg?: number;
  readonly material1: HertzMaterialSpec;
  /** Material of body 2 (defaults to material1). */
  readonly material2?: HertzMaterialSpec;
}

export interface HertzianContactResult {
  readonly geometry: HertzianContactGeometryKind;
  /** Combined effective Hertz modulus E* in MPa. */
  readonly effectiveModulusMPa: number;
  /** Equivalent radius of curvature R* in mm. */
  readonly equivalentRadiusMM: number;
  /** Contact patch semi-major axis a and semi-minor axis b in mm (a == b for circular; b = half-width, a = L/2 for line). */
  readonly contactSemiMajorMM: number;
  readonly contactSemiMinorMM: number;
  /** Total contact patch area in mm^2. */
  readonly contactAreaMM2: number;
  /** Peak Hertzian contact pressure p_max in MPa. */
  readonly maxContactPressureMPa: number;
  /** Mean contact pressure p_m = F / A in MPa. */
  readonly meanContactPressureMPa: number;
  /** Elastic mutual approach deflection delta in mm. */
  readonly elasticApproachMM: number;
  /** Peak subsurface maximum shear stress tau_max in MPa and its exact depth z_max (mm). */
  readonly maxSubsurfaceShearMPa: number;
  readonly maxShearDepthMM: number;
  /** Peak subsurface von Mises equivalent stress in MPa and its depth (mm). */
  readonly maxSubsurfaceVonMisesMPa: number;
  readonly maxVonMisesDepthMM: number;
  /** Subsurface von Mises yield safety factor (Infinity if no yieldStrengthMPa provided). */
  readonly yieldSafetyFactor: number;
}

function vonMisesPrincipal(s1: number, s2: number, s3: number): number {
  const d12 = s1 - s2;
  const d23 = s2 - s3;
  const d31 = s3 - s1;
  return Math.sqrt(0.5 * (d12 * d12 + d23 * d23 + d31 * d31));
}

/**
 * Evaluates exact Hertzian 3D elastic contact pressure, patch dimensions, approach deflection,
 * and subsurface maximum shear / von Mises stresses for spherical, cylindrical, and crossed-cylinder contacts.
 */
export function analyzeHertzianContact(spec: HertzianContactSpec): HertzianContactResult {
  const F = spec.normalLoadN;
  const R1 = spec.radius1MM;
  if (!(Number.isFinite(F) && F > 0) || !(Number.isFinite(R1) && R1 > 0)) {
    throw new RangeError('HertzianContactSpec requires finite positive normalLoadN and radius1MM.');
  }

  const m1 = spec.material1;
  const m2 = spec.material2 ?? m1;
  for (const [label, m] of [['material1', m1], ['material2', m2]] as const) {
    if (!(Number.isFinite(m.elasticModulusMPa) && m.elasticModulusMPa > 0)) {
      throw new RangeError(`${label}.elasticModulusMPa must be finite and positive (got ${String(m.elasticModulusMPa)})`);
    }
    if (!(Number.isFinite(m.poissonsRatio) && m.poissonsRatio > -1 && m.poissonsRatio < 0.5)) {
      throw new RangeError(`${label}.poissonsRatio must be finite in (-1, 0.5) (got ${String(m.poissonsRatio)})`);
    }
    if (m.yieldStrengthMPa !== undefined && !(Number.isFinite(m.yieldStrengthMPa) && m.yieldStrengthMPa > 0)) {
      throw new RangeError(`${label}.yieldStrengthMPa must be finite and positive`);
    }
  }
  const eStar = 1 / ((1 - m1.poissonsRatio * m1.poissonsRatio) / m1.elasticModulusMPa +
    (1 - m2.poissonsRatio * m2.poissonsRatio) / m2.elasticModulusMPa);
  const nuRef = Math.min(m1.poissonsRatio, m2.poissonsRatio);
  const minSy = Math.min(
    m1.yieldStrengthMPa ?? Infinity,
    m2.yieldStrengthMPa ?? Infinity,
  );

  // 1. Spherical point contact (circular contact area)
  if (spec.geometry === 'sphere-on-plane' || spec.geometry === 'sphere-on-sphere') {
    const invR2 = spec.geometry === 'sphere-on-plane' ? 0 : 1 / (spec.radius2MM ?? Infinity);
    const invRStar = 1 / R1 + invR2;
    if (!(invRStar > 0)) {
      throw new Error('Invalid concave sphere radius2MM: require |R2| > R1 for conforming contact.');
    }
    const rStar = 1 / invRStar;
    const a = Math.cbrt((3 * F * rStar) / (4 * eStar));
    const pMax = (3 * F) / (2 * Math.PI * a * a);
    const pMean = (2 / 3) * pMax;
    const delta = (a * a) / rStar;

    // Scan exact Shigley Eq. 3-69 axisymmetric subsurface stress along z/a in [0, 2.0]
    let maxTau = 0, zTau = 0;
    let maxVm = 0, zVm = 0;
    const steps = 400;
    for (let i = 1; i <= steps; i++) {
      const u = (i / steps) * 2.0; // u = z / a
      const sz = -pMax / (1 + u * u);
      const sx = -pMax * ((1 + nuRef) * (1 - u * Math.atan(1 / u)) - 0.5 / (1 + u * u));
      const tau = 0.5 * Math.abs(sx - sz);
      const vm = Math.abs(sx - sz);
      if (tau > maxTau) { maxTau = tau; zTau = u * a; }
      if (vm > maxVm) { maxVm = vm; zVm = u * a; }
    }

    return {
      geometry: spec.geometry,
      effectiveModulusMPa: eStar,
      equivalentRadiusMM: rStar,
      contactSemiMajorMM: a,
      contactSemiMinorMM: a,
      contactAreaMM2: Math.PI * a * a,
      maxContactPressureMPa: pMax,
      meanContactPressureMPa: pMean,
      elasticApproachMM: delta,
      maxSubsurfaceShearMPa: maxTau,
      maxShearDepthMM: zTau,
      maxSubsurfaceVonMisesMPa: maxVm,
      maxVonMisesDepthMM: zVm,
      yieldSafetyFactor: Number.isFinite(minSy) && maxVm > 1e-12 ? minSy / maxVm : Infinity,
    };
  }

  // 2. Parallel cylindrical line contact (rectangular contact strip 2*b x L)
  if (spec.geometry === 'cylinder-on-plane' || spec.geometry === 'parallel-cylinders') {
    const L = spec.contactLengthMM;
    if (!L || !(L > 0)) {
      throw new Error('Cylindrical line contact requires positive contactLengthMM.');
    }
    const invR2 = spec.geometry === 'cylinder-on-plane' ? 0 : 1 / (spec.radius2MM ?? Infinity);
    const invRStar = 1 / R1 + invR2;
    if (!(invRStar > 0)) {
      throw new Error('Invalid concave bore radius2MM: require |R2| > R1.');
    }
    const rStar = 1 / invRStar;
    const b = Math.sqrt((4 * F * rStar) / (Math.PI * L * eStar));
    const pMax = (2 * F) / (Math.PI * b * L);
    const pMean = (Math.PI / 4) * pMax;

    // Johnson Eq. 4.30 elastic compression of two cylinders of diameters 2*R1, 2*R2
    const d1 = 2 * R1;
    const d2 = spec.geometry === 'cylinder-on-plane' ? d1 : Math.abs(2 * (spec.radius2MM ?? R1));
    const delta =
      (F / (Math.PI * L * eStar)) *
      (Math.log((2 * d1) / b) + Math.log((2 * d2) / b) - 1);

    // Scan exact Shigley Eq. 3-73 plane-strain subsurface stress along z/b in [0, 2.5]
    let maxTau = 0, zTau = 0;
    let maxVm = 0, zVm = 0;
    const steps = 500;
    for (let i = 1; i <= steps; i++) {
      const u = (i / steps) * 2.5; // u = z / b
      const root = Math.sqrt(1 + u * u);
      const sz = -pMax / root;
      const sx = -pMax * ((1 + 2 * u * u) / root - 2 * u);
      const sy = -2 * nuRef * pMax * (root - u);
      const tau = 0.5 * (Math.max(sx, sy, sz) - Math.min(sx, sy, sz));
      const vm = vonMisesPrincipal(sx, sy, sz);
      if (tau > maxTau) { maxTau = tau; zTau = u * b; }
      if (vm > maxVm) { maxVm = vm; zVm = u * b; }
    }

    return {
      geometry: spec.geometry,
      effectiveModulusMPa: eStar,
      equivalentRadiusMM: rStar,
      contactSemiMajorMM: L * 0.5,
      contactSemiMinorMM: b,
      contactAreaMM2: 2 * b * L,
      maxContactPressureMPa: pMax,
      meanContactPressureMPa: pMean,
      elasticApproachMM: Math.max(0, delta),
      maxSubsurfaceShearMPa: maxTau,
      maxShearDepthMM: zTau,
      maxSubsurfaceVonMisesMPa: maxVm,
      maxVonMisesDepthMM: zVm,
      yieldSafetyFactor: Number.isFinite(minSy) && maxVm > 1e-12 ? minSy / maxVm : Infinity,
    };
  }

  // 3. Crossed Cylinders elliptical point contact (Hamrock & Brewe 1983 simplified elliptic integrals)
  const R2 = spec.radius2MM;
  if (!R2 || !(Number.isFinite(R2) && R2 > 0)) {
    throw new RangeError('Crossed-cylinders contact requires finite positive radius2MM.');
  }
  const crossingAngleDeg = spec.crossingAngleDeg ?? 90;
  if (!Number.isFinite(crossingAngleDeg) || Math.abs(Math.sin((crossingAngleDeg * Math.PI) / 180)) <= 1e-6) {
    throw new RangeError(`Crossed-cylinders contact requires finite non-parallel crossingAngleDeg (got ${String(crossingAngleDeg)})`);
  }
  const gammaRad = (crossingAngleDeg * Math.PI) / 180;
  const kSum = 1 / R1 + 1 / R2; // 2*(A + B)
  const kDiff = Math.sqrt(
    Math.pow(1 / R1 - 1 / R2, 2) + (4 / (R1 * R2)) * Math.pow(Math.cos(gammaRad), 2),
  );
  const A = 0.5 * (kSum - kDiff);
  const B = 0.5 * (kSum + kDiff);
  const Rx = 1 / (2 * A);
  const Ry = 1 / (2 * B);
  const alpha = Math.max(1.0, Rx / Ry);
  const rStar = 1 / kSum;

  // Hamrock & Brewe (1983) closed-form fits accurate to <1.5% across alpha in [1..100]
  const kEllip = Math.pow(alpha, 2 / Math.PI); // ellipticity ratio a / b >= 1
  const qE = 1 + (Math.PI / 2 - 1) / alpha;    // complete elliptic integral of 2nd kind E(e)
  const qK = Math.PI / 2 + (Math.PI / 2 - 1) * Math.log(alpha); // 1st kind K(e)

  const ePrime = 2 * eStar; // Hamrock & Brewe reduced modulus E' = 2 * E*
  const a = Math.cbrt((6 * kEllip * kEllip * qE * F * rStar) / (Math.PI * ePrime));
  const b = a / kEllip;
  const pMax = (3 * F) / (2 * Math.PI * a * b);
  const pMean = (2 / 3) * pMax;
  const delta = qK * Math.cbrt((9 * F * F) / (2 * Math.PI * Math.PI * kEllip * kEllip * qE * rStar * ePrime * ePrime));
  // Subsurface shear & von Mises for elliptical contact (transitions smoothly from 0.31*pMax at circular to 0.30*pMax at line)
  const blend = Math.min(1, (kEllip - 1) / 5);
  const maxTau = (0.31 - 0.01 * blend) * pMax;
  const zTau = (0.48 + 0.30 * blend) * b;
  const maxVm = 2 * maxTau;

  return {
    geometry: spec.geometry,
    effectiveModulusMPa: eStar,
    equivalentRadiusMM: rStar,
    contactSemiMajorMM: a,
    contactSemiMinorMM: b,
    contactAreaMM2: Math.PI * a * b,
    maxContactPressureMPa: pMax,
    meanContactPressureMPa: pMean,
    elasticApproachMM: delta,
    maxSubsurfaceShearMPa: maxTau,
    maxShearDepthMM: zTau,
    maxSubsurfaceVonMisesMPa: maxVm,
    maxVonMisesDepthMM: zTau,
    yieldSafetyFactor: Number.isFinite(minSy) && maxVm > 1e-12 ? minSy / maxVm : Infinity,
  };
}

export type ClutchWearAssumption = 'uniform-wear' | 'uniform-pressure';

export interface ClutchBrakeThermalSpec {
  /** Inner friction lining radius ri in mm. */
  readonly innerRadiusMM: number;
  /** Outer friction lining radius ro in mm (> innerRadiusMM). */
  readonly outerRadiusMM: number;
  /** Pad angular arc span in degrees (360 = full annular disc clutch; e.g. 60 = caliper disc brake; default: 360). */
  readonly padArcAngleDeg?: number;
  /** Number of active friction contact faces (e.g. 2 for single-disc double-sided caliper/clutch; default: 2). */
  readonly frictionFaceCount?: number;
  /** Friction lining dynamic coefficient mu (typical: 0.25..0.45 dry, 0.08..0.14 wet). */
  readonly frictionMu: number;
  /** Actuating axial clamping force Fa in N (provide actuatingForceN OR maxInterfacePressureMPa). */
  readonly actuatingForceN?: number;
  /** Peak allowable interface pressure p_max in MPa (used if actuatingForceN is omitted). */
  readonly maxInterfacePressureMPa?: number;
  /** Friction wear model (default: 'uniform-wear' for worn-in discs). */
  readonly wearModel?: ClutchWearAssumption;
  /** Optional dynamic braking / engagement parameters for energy & adiabatic temperature rise. */
  readonly initialRpm?: number;
  readonly finalRpm?: number;
  /** Reflected rotating mass moment of inertia J in kg*m^2. */
  readonly rotorInertiaKgM2?: number;
  /** Thermal sink rotor mass in kg (for single-stop adiabatic temperature rise deltaT). */
  readonly rotorMassKg?: number;
  /** Rotor specific heat capacity cp in J/(kg*K) (default: 460 cast iron/steel). */
  readonly rotorSpecificHeatJPerKgK?: number;
}

export interface ClutchBrakeThermalResult {
  readonly wearModel: ClutchWearAssumption;
  /** Effective mean friction radius re in mm. */
  readonly effectiveRadiusMM: number;
  /** Active friction lining area per face (mm^2) and total across all faces (mm^2). */
  readonly liningAreaPerFaceMM2: number;
  readonly totalLiningAreaMM2: number;
  /** Axial clamping force Fa per interface (N). */
  readonly actuatingForceN: number;
  /** Peak interface contact pressure p_max (MPa) and average pressure p_avg (MPa). */
  readonly maxInterfacePressureMPa: number;
  readonly meanInterfacePressureMPa: number;
  /** Total braking / clutch torque capacity T (N*m). */
  readonly torqueCapacityNm: number;
  /** Dynamic braking results (0 when initialRpm or rotorInertiaKgM2 omitted). */
  readonly kineticEnergyDissipatedJ: number;
  readonly angularDecelerationRadPerS2: number;
  readonly stoppingTimeSec: number;
  readonly stoppingRevolutions: number;
  readonly averageBrakingPowerW: number;
  readonly peakHeatFluxWPerM2: number;
  /** Single-stop adiabatic rotor bulk temperature rise deltaT (degC). */
  readonly adiabaticTempRiseC: number;
}

/**
 * Analyzes an annular multi-plate friction clutch or caliper disc brake under Uniform-Wear
 * or Uniform-Pressure assumptions, including stopping time, kinetic energy, and adiabatic rotor heating.
 */
export function analyzeClutchBrakeThermal(
  spec: ClutchBrakeThermalSpec,
): ClutchBrakeThermalResult {
  const ri = spec.innerRadiusMM;
  const ro = spec.outerRadiusMM;
  if (!(ri > 0) || !(ro > ri) || !(spec.frictionMu > 0)) {
    throw new Error('ClutchBrakeThermalSpec requires 0 < innerRadiusMM < outerRadiusMM and frictionMu > 0.');
  }

  const wearModel: ClutchWearAssumption = spec.wearModel ?? 'uniform-wear';
  const phiRad = (Math.min(360, Math.max(1, spec.padArcAngleDeg ?? 360)) * Math.PI) / 180;
  const faces = Math.max(1, Math.round(spec.frictionFaceCount ?? 2));
  const areaPerFace = 0.5 * phiRad * (ro * ro - ri * ri);
  const totalArea = areaPerFace * faces;

  let Fa: number;
  let pMax: number;
  let rEff: number;

  if (wearModel === 'uniform-wear') {
    rEff = 0.5 * (ri + ro);
    if (spec.actuatingForceN !== undefined) {
      Fa = Math.max(0, spec.actuatingForceN);
      pMax = Fa / (phiRad * ri * (ro - ri));
    } else if (spec.maxInterfacePressureMPa !== undefined) {
      pMax = Math.max(0, spec.maxInterfacePressureMPa);
      Fa = pMax * phiRad * ri * (ro - ri);
    } else {
      throw new Error('Specify either actuatingForceN or maxInterfacePressureMPa.');
    }
  } else {
    rEff = (2 / 3) * ((ro * ro * ro - ri * ri * ri) / (ro * ro - ri * ri));
    if (spec.actuatingForceN !== undefined) {
      Fa = Math.max(0, spec.actuatingForceN);
      pMax = Fa / areaPerFace;
    } else if (spec.maxInterfacePressureMPa !== undefined) {
      pMax = Math.max(0, spec.maxInterfacePressureMPa);
      Fa = pMax * areaPerFace;
    } else {
      throw new Error('Specify either actuatingForceN or maxInterfacePressureMPa.');
    }
  }

  const pMean = Fa / areaPerFace;
  const torqueNm = (faces * spec.frictionMu * Fa * rEff) / 1000;

  // Dynamic stopping & thermal energy balance
  let energyJ = 0;
  let alpha = 0;
  let stopTime = 0;
  let stopRevs = 0;
  let avgPowerW = 0;
  let peakFlux = 0;
  let deltaTC = 0;

  if (spec.initialRpm !== undefined && spec.rotorInertiaKgM2 && spec.rotorInertiaKgM2 > 0 && torqueNm > 1e-12) {
    const w0 = (2 * Math.PI * Math.max(0, spec.initialRpm)) / 60;
    const wf = (2 * Math.PI * Math.max(0, spec.finalRpm ?? 0)) / 60;
    const J = spec.rotorInertiaKgM2;
    energyJ = Math.max(0, 0.5 * J * (w0 * w0 - wf * wf));
    alpha = torqueNm / J;
    stopTime = Math.max(0, (w0 - wf) / alpha);
    stopRevs = (0.5 * (w0 + wf) * stopTime) / (2 * Math.PI);
    avgPowerW = stopTime > 1e-12 ? energyJ / stopTime : 0;
    // Peak instantaneous braking power at t = 0 is T * w0, spread over swept disc face area
    const sweptAreaM2 = faces * Math.PI * (ro * ro - ri * ri) * 1e-6;
    peakFlux = sweptAreaM2 > 1e-12 ? (torqueNm * w0) / sweptAreaM2 : 0;

    if (spec.rotorMassKg && spec.rotorMassKg > 0) {
      const cp = spec.rotorSpecificHeatJPerKgK ?? 460;
      deltaTC = energyJ / (spec.rotorMassKg * cp);
    }
  }

  return {
    wearModel,
    effectiveRadiusMM: rEff,
    liningAreaPerFaceMM2: areaPerFace,
    totalLiningAreaMM2: totalArea,
    actuatingForceN: Fa,
    maxInterfacePressureMPa: pMax,
    meanInterfacePressureMPa: pMean,
    torqueCapacityNm: torqueNm,
    kineticEnergyDissipatedJ: energyJ,
    angularDecelerationRadPerS2: alpha,
    stoppingTimeSec: stopTime,
    stoppingRevolutions: stopRevs,
    averageBrakingPowerW: avgPowerW,
    peakHeatFluxWPerM2: peakFlux,
    adiabaticTempRiseC: deltaTC,
  };
}
