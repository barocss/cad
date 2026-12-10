/**
 * ACI 350 / PCA Circular Concrete Liquid-Containment Tank Shell Solver
 *
 * Benchmarks STAAD, SAFE & PCA Circular Concrete Tanks (Timoshenko Axisymmetric Shell):
 * - Exact 4x4 finite-length cylindrical shell ODE solution under hydrostatic pressure
 *   for fixed-base and hinged-base circular walls across all H^2/(D*t) ratios
 * - Peak ring hoop tension T_max, elevation of T_max, base bending moment M_base,
 *   peak positive wall moment M_pos, and base radial shear V_base
 * - ACI 350 environmental durability factored hoop & vertical reinforcement areas
 */

export type CircularTankBaseCondition = 'fixed' | 'hinged';

export interface ConcreteCircularTankInput {
  /** Tank inner diameter D (m) */
  innerDiameterM: number;
  /** Liquid fill height / wall height H (m) */
  liquidDepthHM: number;
  /** Uniform cylindrical wall thickness t (mm) */
  wallThicknessMm: number;
  /** Wall-to-footing base boundary condition ('fixed' or 'hinged') */
  baseCondition: CircularTankBaseCondition;
  /** Stored liquid unit weight gamma_w (kN/m^3, default 9.81 for water) */
  liquidUnitWeightKnPerM3?: number;
  /** Concrete Poisson's ratio nu (default 0.20) */
  concretePoissonRatio?: number;
  /** Concrete 28-day compressive strength f'_c (MPa, default 35) */
  fcMpa?: number;
  /** Reinforcing steel yield strength f_y (MPa, default 420) */
  fyMpa?: number;
  /** ACI 350 environmental durability factor S_d for hoop direct tension (default 1.65) */
  aci350HoopDurabilityFactor?: number;
  /** ACI 350 environmental durability factor S_d for vertical wall flexure (default 1.30) */
  aci350FlexureDurabilityFactor?: number;
}

export interface ConcreteCircularTankResult {
  baseCondition: CircularTankBaseCondition;
  /** PCA dimensionless tank shape factor H^2 / (D * t) */
  pcaShapeFactorH2OverDt: number;
  /** Cylindrical shell characteristic parameter beta (1/m) and dimensionless beta*H */
  shellParameterBetaPerM: number;
  dimensionlessBetaH: number;
  /** Peak unfactored hydrostatic ring hoop tension T_max (kN/m) & elevation above base (m) */
  maxHoopTensionKnPerM: number;
  elevationOfMaxHoopM: number;
  /** Free-sliding pure membrane base hoop tension gamma_w * H * R (kN/m) for reference */
  pureMembraneBaseHoopKnPerM: number;
  /** Base vertical wall bending moment M_base (kN*m/m, negative = tension on inner face; 0 if hinged) */
  baseVerticalMomentKnMPerM: number;
  /** Peak positive vertical wall bending moment M_pos (kN*m/m, tension on outer face) */
  maxPositiveVerticalMomentKnMPerM: number;
  /** Base radial sliding shear force V_base (kN/m) */
  baseRadialShearKnPerM: number;
  /** ACI 350 factored hoop tension demand T_u,env = 1.4 * S_d,hoop * T_max (kN/m) */
  aci350FactoredHoopTensionKnPerM: number;
  /** Required horizontal hoop reinforcement area per meter wall height A_s,hoop (mm^2/m) */
  requiredHoopSteelMm2PerM: number;
  /** Required vertical flexural reinforcement area per meter perimeter A_s,vert (mm^2/m) */
  requiredVerticalSteelMm2PerM: number;
}

function solveLinear4x4(a: number[][], b: number[]): number[] {
  const m = a.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < 4; col++) {
    let pivot = col;
    for (let row = col + 1; row < 4; row++) {
      if (Math.abs(m[row][col]) > Math.abs(m[pivot][col])) {
        pivot = row;
      }
    }
    if (Math.abs(m[pivot][col]) < 1e-18) {
      throw new Error('Singular cylindrical shell boundary-value matrix');
    }
    [m[col], m[pivot]] = [m[pivot], m[col]];
    const div = m[col][col];
    for (let j = col; j <= 4; j++) m[col][j] /= div;
    for (let row = 0; row < 4; row++) {
      if (row === col) continue;
      const factor = m[row][col];
      for (let j = col; j <= 4; j++) m[row][j] -= factor * m[col][j];
    }
  }
  return [m[0][4], m[1][4], m[2][4], m[3][4]];
}

/**
 * Solves exact Timoshenko finite-length axisymmetric cylindrical shell equations for a
 * circular concrete water tank under hydrostatic load and sizes ACI 350 reinforcement.
 */
export function analyzeConcreteCircularTank(
  input: ConcreteCircularTankInput
): ConcreteCircularTankResult {
  const {
    innerDiameterM: D,
    liquidDepthHM: H,
    wallThicknessMm: tMm,
    baseCondition,
    liquidUnitWeightKnPerM3: gammaW = 9.81,
    concretePoissonRatio: nu = 0.2,
    fcMpa: fc = 35,
    fyMpa: fy = 420,
    aci350HoopDurabilityFactor: sdHoop = 1.65,
    aci350FlexureDurabilityFactor: sdFlex = 1.3,
  } = input;

  if (D <= 0 || H <= 0 || tMm <= 0 || gammaW <= 0 || fc <= 0 || fy <= 0) {
    throw new Error('Tank diameter, height, wall thickness, liquid weight, and strengths must be positive');
  }
  if (nu < 0 || nu >= 0.5) {
    throw new Error('Concrete Poisson ratio must lie in [0, 0.5)');
  }

  const t = tMm / 1000;
  const R = D / 2 + t / 2; // centerline radius (m)
  const pcaShapeFactorH2OverDt = (H * H) / (D * t);

  const beta = Math.pow((3 * (1 - nu * nu)) / (R * R * t * t), 0.25);
  const betaH = beta * H;

  // Work in dimensionless normalized deflection u(z) = w(z) / w_0, where w_0 = gamma_w * R^2 * H / (E * t).
  // Particular solution: u_p(z) = 1 - z/H, u_p'(z) = -1/H, u_p'' = 0, u_p''' = 0.
  // Basis at coordinate z (with s = H - z):
  // f0(z) = exp(-beta*z)*cos(beta*z)
  // f1(z) = exp(-beta*z)*sin(beta*z)
  // f2(z) = exp(-beta*s)*cos(beta*s)
  // f3(z) = exp(-beta*s)*sin(beta*s)
  const evalBasis = (z: number) => {
    const bz = beta * z;
    const bs = beta * (H - z);
    const ez = bz > 60 ? 0 : Math.exp(-bz);
    const es = bs > 60 ? 0 : Math.exp(-bs);
    const cz = Math.cos(bz);
    const sz = Math.sin(bz);
    const cs = Math.cos(bs);
    const ss = Math.sin(bs);

    const f = [ez * cz, ez * sz, es * cs, es * ss];
    const df = [
      beta * ez * (-cz - sz),
      beta * ez * (cz - sz),
      beta * es * (cs + ss),
      beta * es * (ss - cs),
    ];
    const d2f = [
      2 * beta * beta * ez * sz,
      -2 * beta * beta * ez * cz,
      2 * beta * beta * es * ss,
      -2 * beta * beta * es * cs,
    ];
    const d3f = [
      2 * beta * beta * beta * ez * (cz - sz),
      2 * beta * beta * beta * ez * (cz + sz),
      -2 * beta * beta * beta * es * (cs - ss),
      -2 * beta * beta * beta * es * (cs + ss),
    ];
    return { f, df, d2f, d3f };
  };

  const at0 = evalBasis(0);
  const atH = evalBasis(H);

  // Boundary conditions:
  // 1) u(0) = 0 -> sum c_i f_i(0) = -1
  // 2) Fixed: u'(0) = 0 -> sum c_i df_i(0) = +1/H
  //    Hinged: u''(0) = 0 -> sum c_i d2f_i(0) = 0
  // 3) Free top moment: u''(H) = 0 -> sum c_i d2f_i(H) = 0
  // 4) Free top shear: u'''(H) = 0 -> sum c_i d3f_i(H) = 0
  const matA = [
    at0.f,
    baseCondition === 'fixed' ? at0.df : at0.d2f,
    atH.d2f,
    atH.d3f,
  ];
  const vecB = [-1, baseCondition === 'fixed' ? 1 / H : 0, 0, 0];
  const c = solveLinear4x4(matA, vecB);

  const pureMembraneBaseHoopKnPerM = gammaW * H * R; // (E*t/R) * w_0
  // Note D_s * w_0 = [E*t / (4*beta^4*R^2)] * [gamma_w * R^2 * H / (E*t)] = gamma_w * H / (4 * beta^4)
  const dsW0 = (gammaW * H) / (4 * Math.pow(beta, 4));

  const evalSection = (z: number) => {
    const b = evalBasis(z);
    let u = 1 - z / H;
    let d2u = 0;
    let d3u = 0;
    for (let i = 0; i < 4; i++) {
      u += c[i] * b.f[i];
      d2u += c[i] * b.d2f[i];
      d3u += c[i] * b.d3f[i];
    }
    const hoopKnPerM = pureMembraneBaseHoopKnPerM * u;
    // Sign convention: negative moment = tension on inner face (at fixed base)
    const momentKnMPerM = -dsW0 * d2u;
    const shearKnPerM = -dsW0 * d3u;
    return { hoopKnPerM, momentKnMPerM, shearKnPerM };
  };

  let maxHoopTensionKnPerM = 0;
  let elevationOfMaxHoopM = 0;
  let maxPositiveVerticalMomentKnMPerM = 0;

  const slices = 200;
  for (let i = 0; i <= slices; i++) {
    const z = (H * i) / slices;
    const s = evalSection(z);
    if (s.hoopKnPerM > maxHoopTensionKnPerM) {
      maxHoopTensionKnPerM = s.hoopKnPerM;
      elevationOfMaxHoopM = z;
    }
    if (s.momentKnMPerM > maxPositiveVerticalMomentKnMPerM) {
      maxPositiveVerticalMomentKnMPerM = s.momentKnMPerM;
    }
  }

  const baseSec = evalSection(0);
  const baseVerticalMomentKnMPerM = Math.abs(baseSec.momentKnMPerM) < 1e-9 ? 0 : baseSec.momentKnMPerM;
  const baseRadialShearKnPerM = Math.abs(baseSec.shearKnPerM);

  // ACI 350-20 environmental factored demands (fluid load factor 1.4 * Sd)
  const aci350FactoredHoopTensionKnPerM = 1.4 * sdHoop * maxHoopTensionKnPerM;
  const requiredHoopSteelMm2PerM = (aci350FactoredHoopTensionKnPerM * 1000) / (0.9 * fy);

  const governingMomentKnMPerM = Math.max(
    Math.abs(baseVerticalMomentKnMPerM),
    maxPositiveVerticalMomentKnMPerM
  );
  const factoredMomentKnMPerM = 1.4 * sdFlex * governingMomentKnMPerM;
  const effDepthMm = Math.max(50, tMm - 60); // 50 mm liquid-face cover + half bar
  const requiredVerticalSteelMm2PerM = Math.max(
    0.003 * 1000 * tMm, // ACI 350 minimum shrinkage/temp steel
    (factoredMomentKnMPerM * 1e6) / (0.9 * fy * 0.9 * effDepthMm)
  );

  return {
    baseCondition,
    pcaShapeFactorH2OverDt,
    shellParameterBetaPerM: beta,
    dimensionlessBetaH: betaH,
    maxHoopTensionKnPerM,
    elevationOfMaxHoopM,
    pureMembraneBaseHoopKnPerM,
    baseVerticalMomentKnMPerM,
    maxPositiveVerticalMomentKnMPerM,
    baseRadialShearKnPerM,
    aci350FactoredHoopTensionKnPerM,
    requiredHoopSteelMm2PerM,
    requiredVerticalSteelMm2PerM,
  };
}
