// Wave 10 Item 1 (#2304): Lamé Thick-Walled Cylinder, Interference Shrink-Fit Assembly
// & ASME BPVC Section VIII Div. 1 Pressure Vessel Shell/Head Calculator.
//
// Benchmarks Autodesk Inventor Design Accelerator Press-Fit, Roark's Formulas & ASME BPVC Sec VIII.

export interface PressFitMaterialSpec {
  readonly name?: string;
  /** Elastic modulus E in MPa. */
  readonly elasticModulusMPa: number;
  /** Poisson's ratio nu. */
  readonly poissonsRatio: number;
  /** Yield strength Sy in MPa. */
  readonly yieldStrengthMPa: number;
  /** Coefficient of linear thermal expansion alpha in 1/degC (e.g. 11.7e-6 steel, 23.6e-6 Al6061). */
  readonly thermalExpansionPerC?: number;
}

export interface InterferenceShrinkFitSpec {
  /** Nominal mating interface diameter d = 2*R in mm. */
  readonly nominalDiameterMM: number;
  /** Hub outer diameter Do = 2*ro in mm (> nominalDiameterMM). */
  readonly hubOuterDiameterMM: number;
  /** Shaft inner bore diameter di = 2*ri in mm (0 for solid shaft, default: 0). */
  readonly shaftInnerDiameterMM?: number;
  /** Axial engagement length L in mm. */
  readonly engagementLengthMM: number;
  /** Total diametral interference delta_d = d_shaft - d_hub in mm (> 0). */
  readonly diametralInterferenceMM: number;
  readonly shaftMaterial: PressFitMaterialSpec;
  readonly hubMaterial: PressFitMaterialSpec;
  /** Friction coefficient for holding torque & axial slip capacity (default: 0.15). */
  readonly slipFrictionMu?: number;
  /** Friction coefficient during hydraulic/arbor press assembly (default: 0.12). */
  readonly pressFrictionMu?: number;
  /** Extra diametral drop-in clearance for thermal shrink-fit heating calculation (default: 0.05 mm). */
  readonly shrinkAssemblyClearanceMM?: number;
  /** Ambient room temperature in degC (default: 20). */
  readonly ambientTempC?: number;
}

export interface InterferenceShrinkFitResult {
  /** Interface radial contact pressure p in MPa. */
  readonly interfacePressureMPa: number;
  /** Hub bore stresses (critical hub location). */
  readonly hubBoreRadialStressMPa: number;
  readonly hubBoreHoopStressMPa: number;
  readonly hubOuterHoopStressMPa: number;
  readonly hubMaxVonMisesMPa: number;
  readonly hubYieldSafetyFactor: number;
  /** Hub outer diameter radial growth delta_ro in mm. */
  readonly hubOuterRadialExpansionMM: number;
  /** Shaft stresses (inner bore for hollow shaft, uniform for solid shaft). */
  readonly shaftInterfaceRadialStressMPa: number;
  readonly shaftMaxCompressiveHoopMPa: number;
  readonly shaftMaxVonMisesMPa: number;
  readonly shaftYieldSafetyFactor: number;
  /** Maximum transmissible friction slip torque T_slip in N*m. */
  readonly slipTorqueCapacityNm: number;
  /** Maximum axial holding force F_axial in N (using slipFrictionMu). */
  readonly axialHoldingForceN: number;
  /** Required axial hydraulic press-fit assembly force F_press in N (using pressFrictionMu). */
  readonly assemblyPressForceN: number;
  /** Minimum hub temperature rise deltaT (degC) and target oven temp (degC) for thermal shrink fit. */
  readonly shrinkFitDeltaTC: number;
  readonly shrinkFitTargetTempC: number;
  readonly passesYieldChecks: boolean;
}

function vonMises3D(s1: number, s2: number, s3: number): number {
  const d12 = s1 - s2;
  const d23 = s2 - s3;
  const d31 = s3 - s1;
  return Math.sqrt(0.5 * (d12 * d12 + d23 * d23 + d31 * d31));
}

function validatePressFitMaterial(mat: PressFitMaterialSpec, label: string): void {
  if (!Number.isFinite(mat.elasticModulusMPa) || !(mat.elasticModulusMPa > 0)) {
    throw new Error(`${label}.elasticModulusMPa must be a positive finite number (got ${mat.elasticModulusMPa}).`);
  }
  if (!Number.isFinite(mat.yieldStrengthMPa) || !(mat.yieldStrengthMPa > 0)) {
    throw new Error(`${label}.yieldStrengthMPa must be a positive finite number (got ${mat.yieldStrengthMPa}).`);
  }
  if (!Number.isFinite(mat.poissonsRatio) || !(mat.poissonsRatio >= 0 && mat.poissonsRatio < 0.5)) {
    throw new Error(`${label}.poissonsRatio must be finite in [0, 0.5) (got ${mat.poissonsRatio}).`);
  }
  if (
    mat.thermalExpansionPerC !== undefined
    && (!Number.isFinite(mat.thermalExpansionPerC) || !(mat.thermalExpansionPerC > 0))
  ) {
    throw new Error(`${label}.thermalExpansionPerC must be a positive finite number (got ${mat.thermalExpansionPerC}).`);
  }
}

/**
 * Computes exact Lamé interference shrink-fit pressure, hub & shaft triaxial/von Mises stresses,
 * press-fit assembly force, slip torque capacity, and thermal shrink-fit heating temperature.
 */
export function analyzeInterferenceShrinkFit(
  spec: InterferenceShrinkFitSpec,
): InterferenceShrinkFitResult {
  const rawShaftInnerDia = spec.shaftInnerDiameterMM ?? 0;
  if (!Number.isFinite(rawShaftInnerDia) || rawShaftInnerDia < 0) {
    throw new Error(`shaftInnerDiameterMM must be a non-negative finite number (got ${rawShaftInnerDia}).`);
  }
  if (
    !Number.isFinite(spec.nominalDiameterMM) || !(spec.nominalDiameterMM > 0)
    || !Number.isFinite(spec.hubOuterDiameterMM) || !(spec.hubOuterDiameterMM > 0)
    || !Number.isFinite(spec.engagementLengthMM) || !(spec.engagementLengthMM > 0)
    || !Number.isFinite(spec.diametralInterferenceMM) || !(spec.diametralInterferenceMM > 0)
  ) {
    throw new Error(
      'Invalid shrink-fit geometry: nominalDiameterMM, hubOuterDiameterMM, engagementLengthMM, and diametralInterferenceMM must be positive finite numbers.',
    );
  }

  const R = spec.nominalDiameterMM * 0.5;
  const ro = spec.hubOuterDiameterMM * 0.5;
  const ri = rawShaftInnerDia * 0.5;
  const L = spec.engagementLengthMM;
  const deltaR = spec.diametralInterferenceMM * 0.5;

  if (!(ri >= 0 && ri < R && R < ro)) {
    throw new Error('Invalid shrink-fit geometry: require 0 <= ri < R < ro.');
  }

  validatePressFitMaterial(spec.shaftMaterial, 'shaftMaterial');
  validatePressFitMaterial(spec.hubMaterial, 'hubMaterial');

  const muSlip = spec.slipFrictionMu ?? 0.15;
  const muPress = spec.pressFrictionMu ?? 0.12;
  const clearance = spec.shrinkAssemblyClearanceMM ?? 0.05;
  const ambient = spec.ambientTempC ?? 20;
  if (!Number.isFinite(muSlip) || muSlip < 0) {
    throw new Error(`slipFrictionMu must be a non-negative finite number (got ${muSlip}).`);
  }
  if (!Number.isFinite(muPress) || muPress < 0) {
    throw new Error(`pressFrictionMu must be a non-negative finite number (got ${muPress}).`);
  }
  if (!Number.isFinite(clearance) || clearance < 0) {
    throw new Error(`shrinkAssemblyClearanceMM must be a non-negative finite number (got ${clearance}).`);
  }
  if (!Number.isFinite(ambient)) {
    throw new Error(`ambientTempC must be a finite number (got ${ambient}).`);
  }

  const Eo = spec.hubMaterial.elasticModulusMPa;
  const nuo = spec.hubMaterial.poissonsRatio;
  const Ei = spec.shaftMaterial.elasticModulusMPa;
  const nui = spec.shaftMaterial.poissonsRatio;

  const ro2 = ro * ro;
  const R2 = R * R;
  const ri2 = ri * ri;

  // Exact Shigley Eq. 3-56 Lamé compliance factors
  const hubFactor = ((ro2 + R2) / (ro2 - R2) + nuo) / Eo;
  const shaftFactor = ((R2 + ri2) / (R2 - ri2) - nui) / Ei;
  const p = deltaR / (R * (hubFactor + shaftFactor));

  // Hub stresses (plane stress: sigma_z = 0)
  const hubBoreRadial = -p;
  const hubBoreHoop = p * ((ro2 + R2) / (ro2 - R2));
  const hubOuterHoop = p * ((2 * R2) / (ro2 - R2));
  const hubMaxVonMises = vonMises3D(hubBoreHoop, hubBoreRadial, 0);
  const hubYieldSafetyFactor = spec.hubMaterial.yieldStrengthMPa / hubMaxVonMises;

  // Hub outer radial expansion u_r(ro) = (ro / Eo) * sigma_theta(ro)
  const hubOuterRadialExpansionMM = (ro / Eo) * hubOuterHoop;

  // Shaft stresses (external pressure p at R)
  const shaftInterfaceRadial = -p;
  const shaftMaxCompressiveHoop = ri > 1e-9 ? (-2 * p * R2) / (R2 - ri2) : -p;
  const shaftMaxVonMises =
    ri > 1e-9
      ? Math.abs(shaftMaxCompressiveHoop) // at bore: sigma_r = 0, sigma_z = 0
      : p; // solid shaft: sigma_r = sigma_theta = -p, sigma_z = 0 -> vm = p
  const shaftYieldSafetyFactor = spec.shaftMaterial.yieldStrengthMPa / shaftMaxVonMises;

  // Friction capacity & assembly press force
  const contactAreaMM2 = 2 * Math.PI * R * L;
  const normalForceN = p * contactAreaMM2;
  const axialHoldingForceN = muSlip * normalForceN;
  const assemblyPressForceN = muPress * normalForceN;
  const slipTorqueCapacityNm = (axialHoldingForceN * R) / 1000;

  // Thermal shrink-fit oven heating delta-T for hub
  const alphaHub = spec.hubMaterial.thermalExpansionPerC ?? 11.7e-6;
  const shrinkFitDeltaTC = (spec.diametralInterferenceMM + clearance) / (alphaHub * spec.nominalDiameterMM);
  const shrinkFitTargetTempC = ambient + shrinkFitDeltaTC;

  return {
    interfacePressureMPa: p,
    hubBoreRadialStressMPa: hubBoreRadial,
    hubBoreHoopStressMPa: hubBoreHoop,
    hubOuterHoopStressMPa: hubOuterHoop,
    hubMaxVonMisesMPa: hubMaxVonMises,
    hubYieldSafetyFactor,
    hubOuterRadialExpansionMM,
    shaftInterfaceRadialStressMPa: shaftInterfaceRadial,
    shaftMaxCompressiveHoopMPa: shaftMaxCompressiveHoop,
    shaftMaxVonMisesMPa: shaftMaxVonMises,
    shaftYieldSafetyFactor,
    slipTorqueCapacityNm,
    axialHoldingForceN,
    assemblyPressForceN,
    shrinkFitDeltaTC,
    shrinkFitTargetTempC,
    passesYieldChecks: hubYieldSafetyFactor >= 1.0 && shaftYieldSafetyFactor >= 1.0,
  };
}

export type PressureVesselGeometryKind =
  | 'cylindrical-shell'
  | 'spherical-shell'
  | 'hemispherical-head'
  | 'ellipsoidal-2to1-head'
  | 'torispherical-fd-head';

export interface PressureVesselSpec {
  readonly geometry: PressureVesselGeometryKind;
  /** Inside diameter Di in mm. */
  readonly insideDiameterMM: number;
  /** Actual nominal wall thickness t in mm. */
  readonly wallThicknessMM: number;
  /** Internal gauge design pressure Pi in MPa (default: 0). */
  readonly internalPressureMPa: number;
  /** External pressure Po in MPa (default: 0). */
  readonly externalPressureMPa?: number;
  /** ASME Section II allowable design stress S in MPa (or yieldStrengthMPa for yield SF). */
  readonly allowableStressMPa: number;
  /** Optional material yield strength Sy in MPa for Lamé von Mises yield check (defaults to 1.5 * S). */
  readonly yieldStrengthMPa?: number;
  /** Weld joint efficiency E in (0, 1] (default: 1.0 full RT; 0.85 spot RT; 0.70 no RT). */
  readonly weldJointEfficiency?: number;
  /** Corrosion allowance CA in mm (default: 0). */
  readonly corrosionAllowanceMM?: number;
  /** True for closed-end cylindrical vessel (adds longitudinal stress sigma_z, default: true). */
  readonly closedEnds?: boolean;
}

export interface PressureVesselResult {
  readonly geometry: PressureVesselGeometryKind;
  /** Corroded effective wall thickness t_eff = t - CA (mm). */
  readonly effectiveWallThicknessMM: number;
  /** Radius-to-thickness ratio Ri / t_eff (> 10 = thin-walled regime, <= 10 = thick-walled Lamé regime). */
  readonly radiusToThicknessRatio: number;
  readonly isThinWalled: boolean;
  /** Exact Lamé stresses at inner surface (for cylindrical/spherical shells) in MPa. */
  readonly innerRadialStressMPa: number;
  readonly innerHoopStressMPa: number;
  readonly innerAxialStressMPa: number;
  readonly innerVonMisesMPa: number;
  /** Exact Lamé stresses at outer surface in MPa. */
  readonly outerHoopStressMPa: number;
  readonly outerVonMisesMPa: number;
  /** ASME BPVC Section VIII Div. 1 minimum required thickness (including corrosion allowance) in mm. */
  readonly asmeRequiredThicknessMM: number;
  /** ASME BPVC Section VIII Div. 1 Maximum Allowable Working Pressure (MAWP) in MPa. */
  readonly asmeMawpMPa: number;
  /** ASME code pressure margin = MAWP / internalPressureMPa. */
  readonly asmeMarginFactor: number;
  /** Lamé von Mises yield safety factor = Sy / max(innerVonMises, outerVonMises). */
  readonly lameYieldSafetyFactor: number;
  readonly passesAsmeCode: boolean;
}

/**
 * Evaluates exact Lamé thick-walled/thin-walled pressure vessel stresses AND ASME BPVC
 * Section VIII Division 1 (UG-27 / UG-32) minimum required wall thickness and MAWP.
 */
const VALID_PRESSURE_VESSEL_GEOMETRIES: ReadonlySet<string> = new Set([
  'cylindrical-shell',
  'spherical-shell',
  'hemispherical-head',
  'ellipsoidal-2to1-head',
  'torispherical-fd-head',
]);

export function analyzePressureVessel(spec: PressureVesselSpec): PressureVesselResult {
  if (!VALID_PRESSURE_VESSEL_GEOMETRIES.has(spec.geometry)) {
    throw new Error(
      `Unsupported pressure vessel geometry "${String(spec.geometry)}". Expected one of: ${[...VALID_PRESSURE_VESSEL_GEOMETRIES].join(', ')}.`,
    );
  }
  const Di = spec.insideDiameterMM;
  const Ri = Di * 0.5;
  const ca = Math.max(0, spec.corrosionAllowanceMM ?? 0);
  const tEff = spec.wallThicknessMM - ca;
  if (!(Di > 0) || !(tEff > 0)) {
    throw new Error('Pressure vessel requires positive insideDiameterMM and wallThicknessMM > corrosionAllowanceMM.');
  }

  if (
    !Number.isFinite(spec.internalPressureMPa)
    || (spec.externalPressureMPa !== undefined && (!Number.isFinite(spec.externalPressureMPa) || spec.externalPressureMPa < 0))
    || !Number.isFinite(spec.allowableStressMPa)
    || (spec.yieldStrengthMPa !== undefined && !Number.isFinite(spec.yieldStrengthMPa))
  ) {
    throw new RangeError('Pressure vessel pressures and strengths must be finite (externalPressureMPa >= 0).');
  }

  // Negative gauge internalPressureMPa represents internal vacuum (net external differential pressure);
  // route its magnitude into external pressure Po rather than silently zeroing to 0 MPa!
  const Pi = spec.internalPressureMPa > 0 ? spec.internalPressureMPa : 0;
  const Po = (spec.externalPressureMPa ?? 0) + (spec.internalPressureMPa < 0 ? -spec.internalPressureMPa : 0);
  const S = spec.allowableStressMPa;
  const Sy = spec.yieldStrengthMPa ?? S * 1.5;
  const E = Math.min(1.0, Math.max(0.1, spec.weldJointEfficiency ?? 1.0));
  if (!(S > 0)) throw new Error('allowableStressMPa must be positive.');

  const radiusToThicknessRatio = Ri / tEff;
  const isThinWalled = radiusToThicknessRatio > 10;

  const evalLameStresses = (tWall: number, piVal: number, poVal: number): {
    innerRadial: number; innerHoop: number; innerAxial: number;
    outerHoop: number; outerAxial: number;
    innerVonMises: number; outerVonMises: number; maxVm: number;
  } => {
    const roWall = Ri + tWall;
    let iRadial = -piVal;
    let iHoop: number;
    let iAxial: number;
    let oHoop: number;
    let oAxial: number;

    if (spec.geometry === 'spherical-shell' || spec.geometry === 'hemispherical-head') {
      const ri3 = Ri * Ri * Ri;
      const ro3 = roWall * roWall * roWall;
      const d3 = ro3 - ri3;
      iHoop = (piVal * (ro3 + 2 * ri3) - 3 * poVal * ro3) / (2 * d3);
      iAxial = iHoop;
      oHoop = (3 * piVal * ri3 - poVal * (2 * ro3 + ri3)) / (2 * d3);
      oAxial = oHoop;
    } else if (spec.geometry === 'cylindrical-shell') {
      const ri2 = Ri * Ri;
      const ro2 = roWall * roWall;
      const d2 = ro2 - ri2;
      iHoop = (piVal * (ro2 + ri2) - 2 * poVal * ro2) / d2;
      oHoop = (2 * piVal * ri2 - poVal * (ro2 + ri2)) / d2;
      const axial = spec.closedEnds !== false ? (piVal * ri2 - poVal * ro2) / d2 : 0;
      iAxial = axial;
      oAxial = axial;
    } else {
      const shapeFactor = spec.geometry === 'ellipsoidal-2to1-head' ? 1.0 : 1.77;
      const mem = (shapeFactor * (piVal - poVal) * Ri) / tWall;
      iHoop = mem;
      iAxial = mem * 0.5;
      oHoop = mem;
      oAxial = mem * 0.5;
      iRadial = -piVal;
    }

    const iVm = vonMises3D(iHoop, iAxial, iRadial);
    const oVm = vonMises3D(oHoop, oAxial, -poVal);
    return {
      innerRadial: iRadial,
      innerHoop: iHoop,
      innerAxial: iAxial,
      outerHoop: oHoop,
      outerAxial: oAxial,
      innerVonMises: iVm,
      outerVonMises: oVm,
      maxVm: Math.max(iVm, oVm),
    };
  };

  // 1. ASME BPVC Section VIII Division 1 required thickness (UG-27 & UG-32) & MAWP
  let tReqInt: number;
  let mawpInt: number;

  if (spec.geometry === 'cylindrical-shell') {
    // UG-27(c)(1) circumferential stress (governs over longitudinal)
    const denom = S * E - 0.6 * Pi;
    tReqInt = denom > 1e-9 ? (Pi * Ri) / denom : Infinity;
    mawpInt = (S * E * tEff) / (Ri + 0.6 * tEff);
  } else if (spec.geometry === 'spherical-shell' || spec.geometry === 'hemispherical-head') {
    // UG-27(d) / UG-32(f)
    const denom = 2 * S * E - 0.2 * Pi;
    tReqInt = denom > 1e-9 ? (Pi * Ri) / denom : Infinity;
    mawpInt = (2 * S * E * tEff) / (Ri + 0.2 * tEff);
  } else if (spec.geometry === 'ellipsoidal-2to1-head') {
    // UG-32(d) standard 2:1 ellipsoidal head
    const denom = 2 * S * E - 0.2 * Pi;
    tReqInt = denom > 1e-9 ? (Pi * Di) / denom : Infinity;
    mawpInt = (2 * S * E * tEff) / (Di + 0.2 * tEff);
  } else {
    // UG-32(e) standard ASME F&D torispherical head (crown radius L = Di, knuckle r = 0.06*Di)
    const denom = S * E - 0.1 * Pi;
    tReqInt = denom > 1e-9 ? (0.885 * Pi * Di) / denom : Infinity;
    mawpInt = (S * E * tEff) / (0.885 * Di + 0.1 * tEff);
  }

  // 2. Exact Lamé thick-walled stresses at current wall thickness
  const stresses = evalLameStresses(tEff, Pi, Po);
  const { innerRadial, innerHoop, innerAxial, outerHoop, innerVonMises, outerVonMises, maxVm } = stresses;
  const lameYieldSafetyFactor = maxVm > 1e-12 ? Sy / maxVm : Infinity;

  // When external pressure Po > 0 is applied, compute required wall thickness so thick-wall Lamé
  // von Mises stress stays within allowable S*E (solving monotonically for tReqExt, #4506).
  let tReqExt = 0;
  let extMargin = Infinity;
  if (Po > 1e-12) {
    const sAllow = S * E;
    const pureExtVmAtCurrent = evalLameStresses(tEff, 0, Po).maxVm;
    extMargin = pureExtVmAtCurrent > 1e-12 ? sAllow / pureExtVmAtCurrent : Infinity;
    // Asymptotic thick-wall (t -> Infinity) inner stress limit under external pressure Po
    let asympVm: number;
    if (spec.geometry === 'spherical-shell' || spec.geometry === 'hemispherical-head') {
      asympVm = vonMises3D(-1.5 * Po, -1.5 * Po, -Pi);
    } else if (spec.geometry === 'cylindrical-shell') {
      const axInf = spec.closedEnds !== false ? -Po : 0;
      asympVm = vonMises3D(-2 * Po, axInf, -Pi);
    } else {
      asympVm = 0;
    }
    if (asympVm >= sAllow - 1e-12) {
      tReqExt = Infinity;
    } else {
      let lo = 1e-9;
      let hi = Math.max(tEff, Ri * 0.25, 1);
      while (evalLameStresses(hi, Pi, Po).maxVm > sAllow && hi < Ri * 1e6) hi *= 2;
      if (evalLameStresses(hi, Pi, Po).maxVm > sAllow) {
        tReqExt = Infinity;
      } else {
        for (let iter = 0; iter < 64; iter++) {
          const mid = 0.5 * (lo + hi);
          if (evalLameStresses(mid, Pi, Po).maxVm > sAllow) lo = mid;
          else hi = mid;
        }
        tReqExt = hi;
      }
    }
  }

  const tReqNet = Math.max(tReqInt, tReqExt);
  const asmeRequiredThicknessMM = tReqNet + ca;
  const intMargin = Pi > 1e-12 ? mawpInt / Pi : Infinity;
  const asmeMarginFactor = Po > 1e-12 ? Math.min(intMargin, extMargin) : intMargin;
  const mawp = mawpInt;

  return {
    geometry: spec.geometry,
    effectiveWallThicknessMM: tEff,
    radiusToThicknessRatio,
    isThinWalled,
    innerRadialStressMPa: innerRadial,
    innerHoopStressMPa: innerHoop,
    innerAxialStressMPa: innerAxial,
    innerVonMisesMPa: innerVonMises,
    outerHoopStressMPa: outerHoop,
    outerVonMisesMPa: outerVonMises,
    asmeRequiredThicknessMM,
    asmeMawpMPa: mawp,
    asmeMarginFactor,
    lameYieldSafetyFactor,
    passesAsmeCode: spec.wallThicknessMM >= asmeRequiredThicknessMM - 1e-9 && lameYieldSafetyFactor >= 1 - 1e-9,
  };
}
