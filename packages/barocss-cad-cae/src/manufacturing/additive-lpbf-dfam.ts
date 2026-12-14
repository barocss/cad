// Wave 17 Item 3 (#2356): LPBF Metal Additive Manufacturing DfAM,
// Exact Rosenthal 3D Moving-Source Melt-Pool Solver, & 3D Mesh Overhang / Support Estimator.
//
// Benchmarks Siemens NX Additive / ANSYS Additive / Rosenthal (1946) / Tang-Pistorius-Beuth (2017).

import { assertAllFiniteFields, assertOwnKey } from '../internal/validation.js';

export type LpbfMetalAlloyId =
  | 'ti6al4v'
  | 'alsi10mg'
  | 'in718'
  | 'ss316l'
  | 'm300-maraging';

export interface LpbfMetalAlloySpec {
  readonly id: LpbfMetalAlloyId;
  readonly name: string;
  /** Effective powder-bed laser absorptivity eta in (0, 1). */
  readonly laserAbsorptivity: number;
  /** Alloy liquidus / melting temperature in Celsius. */
  readonly meltingTempC: number;
  /** Solid thermal conductivity k in W/(m*K). */
  readonly thermalConductivityWPerMK: number;
  /** Solid density rho in kg/m^3. */
  readonly densityKgPerM3: number;
  /** Specific heat capacity cp in J/(kg*K). */
  readonly specificHeatJPerKgK: number;
  /** Recommended volumetric energy density process window [min, max] in J/mm^3. */
  readonly recommendedEnergyDensityRangeJPerMM3: readonly [number, number];
  /** Critical self-supporting overhang angle from horizontal in degrees (default: 45). */
  readonly criticalOverhangAngleDeg: number;
}

export const LPBF_METAL_ALLOYS: Readonly<Record<LpbfMetalAlloyId, LpbfMetalAlloySpec>> = {
  ti6al4v: {
    id: 'ti6al4v',
    name: 'Ti-6Al-4V Grade 23 (LPBF)',
    laserAbsorptivity: 0.42,
    meltingTempC: 1650,
    thermalConductivityWPerMK: 16.0,
    densityKgPerM3: 4430,
    specificHeatJPerKgK: 610,
    recommendedEnergyDensityRangeJPerMM3: [45, 85],
    criticalOverhangAngleDeg: 45,
  },
  alsi10mg: {
    id: 'alsi10mg',
    name: 'AlSi10Mg Aluminum (LPBF)',
    laserAbsorptivity: 0.28,
    meltingTempC: 595,
    thermalConductivityWPerMK: 140.0,
    densityKgPerM3: 2670,
    specificHeatJPerKgK: 910,
    recommendedEnergyDensityRangeJPerMM3: [40, 75],
    criticalOverhangAngleDeg: 45,
  },
  in718: {
    id: 'in718',
    name: 'Inconel 718 Nickel Superalloy (LPBF)',
    laserAbsorptivity: 0.38,
    meltingTempC: 1336,
    thermalConductivityWPerMK: 21.0,
    densityKgPerM3: 8190,
    specificHeatJPerKgK: 530,
    recommendedEnergyDensityRangeJPerMM3: [55, 95],
    criticalOverhangAngleDeg: 45,
  },
  ss316l: {
    id: 'ss316l',
    name: 'AISI 316L Stainless Steel (LPBF)',
    laserAbsorptivity: 0.40,
    meltingTempC: 1400,
    thermalConductivityWPerMK: 22.0,
    densityKgPerM3: 7990,
    specificHeatJPerKgK: 560,
    recommendedEnergyDensityRangeJPerMM3: [55, 110],
    criticalOverhangAngleDeg: 45,
  },
  'm300-maraging': {
    id: 'm300-maraging',
    name: '18Ni300 Maraging Tool Steel (LPBF)',
    laserAbsorptivity: 0.40,
    meltingTempC: 1413,
    thermalConductivityWPerMK: 25.0,
    densityKgPerM3: 8100,
    specificHeatJPerKgK: 500,
    recommendedEnergyDensityRangeJPerMM3: [60, 105],
    criticalOverhangAngleDeg: 45,
  },
};

export interface LpbfProcessWindowSpec {
  readonly alloy: LpbfMetalAlloyId | LpbfMetalAlloySpec;
  /** Laser beam power P in Watts (e.g. 200..400 W). */
  readonly laserPowerW: number;
  /** Laser scan velocity v in mm/s (e.g. 800..1500 mm/s). */
  readonly scanSpeedMMPerSec: number;
  /** Hatch spacing h between adjacent scan tracks in mm (e.g. 0.10 mm). */
  readonly hatchSpacingMM: number;
  /** Powder layer thickness t in mm (e.g. 0.03..0.06 mm). */
  readonly layerThicknessMM: number;
  /** Build plate preheat temperature T0 in Celsius (default: 150 C). */
  readonly preheatTempC?: number;
}

export interface LpbfProcessWindowResult {
  readonly alloyName: string;
  /** Volumetric energy density Ev = P / (v * h * t) in J/mm^3. */
  readonly volumetricEnergyDensityJPerMM3: number;
  /** Linear energy density P / v in J/mm. */
  readonly linearEnergyDensityJPerMM: number;
  /** Volumetric laser scanning build rate in cm^3/h. */
  readonly buildRateCm3PerHour: number;
  /** Exact Rosenthal 3D conduction melt-pool width W and depth D in micrometers (um). */
  readonly meltPoolWidthUM: number;
  readonly meltPoolDepthUM: number;
  /** Tang-Pistorius-Beuth lack-of-fusion criterion (h/W)^2 + (t/D)^2 (<= 1.0 ensures full overlap). */
  readonly lackOfFusionIndex: number;
  /** Predicted melt-pool defect regime. */
  readonly defectRegime: 'lack-of-fusion' | 'optimal-conduction' | 'keyhole-risk';
  readonly withinRecommendedWindow: boolean;
}

/**
 * Exact Rosenthal 3D moving point-source peak cross-sectional isotherm radius r_m (meters)
 * for semi-infinite conduction medium: dT(xi, rho) = (eta*P / (2*pi*k*r)) * exp(-v*(r + xi)/(2*alpha)).
 */
function solveRosenthalMeltRadiusM(
  etaP: number,
  k: number,
  alpha: number,
  vMPerSec: number,
  deltaTm: number,
): number {
  const maxTempAtRho = (rho: number): number => {
    // At fixed perpendicular radius rho, d(dT)/dxi = 0 occurs at xi = -rho * u / sqrt(1 - u^2)
    // where u = -xi/r satisfies: 2*alpha*u / (v*rho) = (1 - u) / sqrt(1 - u^2) = sqrt((1 - u)/(1 + u))
    // Equivalently, solve f(u) = u*sqrt(1 + u) - c*sqrt(1 - u) = 0 on u in [0, 1) with c = v*rho/(2*alpha).
    const c = (vMPerSec * rho) / (2 * alpha);
    let lo = 0;
    let hi = 1 - 1e-12;
    for (let i = 0; i < 40; i++) {
      const m = 0.5 * (lo + hi);
      const val = m * Math.sqrt(1 + m) - c * Math.sqrt(1 - m);
      if (val < 0) lo = m;
      else hi = m;
    }
    const u = 0.5 * (lo + hi);
    const r = rho / Math.sqrt(Math.max(1e-18, 1 - u * u));
    const exponent = -(vMPerSec * r * (1 - u)) / (2 * alpha);
    return (etaP / (2 * Math.PI * k * r)) * Math.exp(exponent);
  };

  // Bracket and bisect on melt-pool radius rho (meters) where maxTempAtRho(rho) == deltaTm
  let lo = 1e-7;
  let hi = 5e-3;
  while (maxTempAtRho(hi) > deltaTm && hi < 0.05) hi *= 2;
  if (maxTempAtRho(lo) <= deltaTm) return 0;

  for (let i = 0; i < 50; i++) {
    const mid = 0.5 * (lo + hi);
    if (maxTempAtRho(mid) > deltaTm) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

/**
 * Evaluates LPBF / SLM metal additive manufacturing process parameters: volumetric energy
 * density, exact Rosenthal 3D melt-pool dimensions, Tang-Pistorius-Beuth lack-of-fusion index,
 * keyhole risk classification, and volumetric build rate.
 */
export function analyzeLpbfProcessWindow(
  spec: LpbfProcessWindowSpec,
): LpbfProcessWindowResult {
  assertAllFiniteFields(spec, 'analyzeLpbfProcessWindow');
  const alloy =
    typeof spec.alloy === 'string'
      ? assertOwnKey(LPBF_METAL_ALLOYS, spec.alloy, 'alloy')
      : spec.alloy;
  const P = spec.laserPowerW;
  const v = spec.scanSpeedMMPerSec;
  const h = spec.hatchSpacingMM;
  const t = spec.layerThicknessMM;
  const t0 = spec.preheatTempC ?? 150;

  if (!(P > 0) || !(v > 0) || !(h > 0) || !(t > 0) || !(t0 < alloy.meltingTempC)) {
    throw new Error('LpbfProcessWindowSpec requires positive P, v, h, t and preheatTempC < alloy.meltingTempC.');
  }

  const ev = P / (v * h * t);
  const linearEv = P / v;
  const buildRateCm3PerHour = v * h * t * 3.6;

  const alpha = alloy.thermalConductivityWPerMK / (alloy.densityKgPerM3 * alloy.specificHeatJPerKgK);
  const rmMeters = solveRosenthalMeltRadiusM(
    alloy.laserAbsorptivity * P,
    alloy.thermalConductivityWPerMK,
    alpha,
    v / 1000,
    alloy.meltingTempC - t0,
  );
  const depthUM = rmMeters * 1e6;
  const widthUM = 2 * depthUM;

  const hUM = h * 1000;
  const tUM = t * 1000;
  const lofIndex = depthUM > 1e-6 && widthUM > 1e-6
    ? Math.pow(hUM / widthUM, 2) + Math.pow(tUM / depthUM, 2)
    : Infinity;

  const [evMin, evMax] = alloy.recommendedEnergyDensityRangeJPerMM3;
  let defectRegime: LpbfProcessWindowResult['defectRegime'];
  if (ev < evMin || lofIndex > 1.0) {
    defectRegime = 'lack-of-fusion';
  } else if (ev > evMax) {
    defectRegime = 'keyhole-risk';
  } else {
    defectRegime = 'optimal-conduction';
  }

  return {
    alloyName: alloy.name,
    volumetricEnergyDensityJPerMM3: ev,
    linearEnergyDensityJPerMM: linearEv,
    buildRateCm3PerHour,
    meltPoolWidthUM: widthUM,
    meltPoolDepthUM: depthUM,
    lackOfFusionIndex: lofIndex,
    defectRegime,
    withinRecommendedWindow: defectRegime === 'optimal-conduction',
  };
}

// ---------------------------------------------------------------------------
// 3D Mesh Overhang Detection, Support Volume Estimation & Build Orientation Ranking
// ---------------------------------------------------------------------------

export type BuildVec3 = readonly [number, number, number];

export interface MeshOverhangOptions {
  /** Build-plate upward direction vector (automatically normalized; default: [0, 0, 1]). */
  readonly buildDirection?: BuildVec3;
  /** Critical self-supporting overhang angle from horizontal in degrees (default: 45). */
  readonly criticalOverhangAngleDeg?: number;
  /** Height tolerance above build-plate zMin to exclude bottom base contact faces (mm, default: 0.25). */
  readonly basePlateToleranceMM?: number;
  /** Support structure solid fill fraction (default: 0.15 for block/lattice supports). */
  readonly supportFillFraction?: number;
}

export interface MeshOverhangResult {
  readonly buildDirection: BuildVec3;
  readonly buildHeightMM: number;
  readonly totalSurfaceAreaMM2: number;
  readonly overhangTriangleCount: number;
  readonly overhangAreaMM2: number;
  readonly overhangAreaFraction: number;
  /** Estimated gross projected prism volume under overhangs down to build plate (mm^3). */
  readonly grossSupportEnvelopeMM3: number;
  /** Estimated net sintered support metal volume (gross * supportFillFraction, mm^3). */
  readonly estimatedSupportVolumeMM3: number;
}

export interface RankedBuildOrientation {
  readonly rank: number;
  readonly score: number;
  readonly analysis: MeshOverhangResult;
}

function normUnit(v: BuildVec3): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]);
  if (!(l > 1e-12)) throw new Error('buildDirection must be a non-zero vector.');
  return [v[0] / l, v[1] / l, v[2] / l];
}

/**
 * Analyzes a 3D triangle mesh for additive-manufacturing downward-facing overhangs exceeding
 * the critical self-supporting angle, estimating support removal area and support volume.
 */
export function analyzeMeshOverhangAndSupports(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  options: MeshOverhangOptions = {},
): MeshOverhangResult {
  const nv = Math.floor(positions.length / 3);
  const nt = Math.floor(indices.length / 3);
  if (nv < 3 || nt < 1) {
    throw new Error('analyzeMeshOverhangAndSupports requires at least 3 vertices and 1 triangle.');
  }
  const dir = normUnit(options.buildDirection ?? [0, 0, 1]);
  const critDeg = options.criticalOverhangAngleDeg ?? 45;
  const baseTol = options.basePlateToleranceMM ?? 0.25;
  const fill = options.supportFillFraction ?? 0.15;

  // Build-axis projection bounds [zMin, zMax]
  let zMin = Infinity;
  let zMax = -Infinity;
  for (let v = 0; v < nv; v++) {
    const h = positions[v * 3] * dir[0] + positions[v * 3 + 1] * dir[1] + positions[v * 3 + 2] * dir[2];
    if (h < zMin) zMin = h;
    if (h > zMax) zMax = h;
  }

  // A face with outward normal n has angle alpha from horizontal equal to acos(|n . dir|)
  // Overhang occurs when downward facing (n . dir < 0) and alpha < critDeg => n . dir < -cos(critDeg).
  const overhangThreshold = -Math.cos((critDeg * Math.PI) / 180);

  let totalArea = 0;
  let overhangArea = 0;
  let overhangCount = 0;
  let grossEnvelope = 0;

  for (let t = 0; t < nt; t++) {
    const i0 = indices[t * 3];
    const i1 = indices[t * 3 + 1];
    const i2 = indices[t * 3 + 2];
    const ax = positions[i0 * 3], ay = positions[i0 * 3 + 1], az = positions[i0 * 3 + 2];
    const bx = positions[i1 * 3], by = positions[i1 * 3 + 1], bz = positions[i1 * 3 + 2];
    const cx = positions[i2 * 3], cy = positions[i2 * 3 + 1], cz = positions[i2 * 3 + 2];

    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const area2 = Math.hypot(nx, ny, nz);
    if (area2 < 1e-15) continue;

    const area = 0.5 * area2;
    totalArea += area;

    const nDotB = (nx * dir[0] + ny * dir[1] + nz * dir[2]) / area2;
    const hCentroid =
      ((ax + bx + cx) * dir[0] + (ay + by + cy) * dir[1] + (az + bz + cz) * dir[2]) / 3;

    if (nDotB < overhangThreshold - 1e-9 && hCentroid > zMin + baseTol) {
      overhangCount++;
      overhangArea += area;
      const projectedArea = area * Math.abs(nDotB);
      grossEnvelope += projectedArea * Math.max(0, hCentroid - zMin);
    }
  }

  return {
    buildDirection: dir,
    buildHeightMM: Math.max(0, zMax - zMin),
    totalSurfaceAreaMM2: totalArea,
    overhangTriangleCount: overhangCount,
    overhangAreaMM2: overhangArea,
    overhangAreaFraction: totalArea > 1e-12 ? overhangArea / totalArea : 0,
    grossSupportEnvelopeMM3: grossEnvelope,
    estimatedSupportVolumeMM3: grossEnvelope * fill,
  };
}

/**
 * Ranks candidate additive build orientations by weighted support volume, overhang area,
 * and Z build height (lower score = better print orientation).
 */
export function rankBuildOrientations(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  candidateDirections: readonly BuildVec3[],
  options: Omit<MeshOverhangOptions, 'buildDirection'> = {},
): readonly RankedBuildOrientation[] {
  if (candidateDirections.length === 0) {
    throw new Error('rankBuildOrientations requires at least one candidate build direction.');
  }
  const results = candidateDirections.map((dir) =>
    analyzeMeshOverhangAndSupports(positions, indices, { ...options, buildDirection: dir }),
  );
  const maxSup = Math.max(1e-9, ...results.map((r) => r.estimatedSupportVolumeMM3));
  const maxHeight = Math.max(1e-9, ...results.map((r) => r.buildHeightMM));
  const maxOverArea = Math.max(1e-9, ...results.map((r) => r.overhangAreaMM2));

  const scored = results
    .map((analysis) => ({
      score:
        0.55 * (analysis.estimatedSupportVolumeMM3 / maxSup) +
        0.25 * (analysis.overhangAreaMM2 / maxOverArea) +
        0.20 * (analysis.buildHeightMM / maxHeight),
      analysis,
    }))
    .sort((a, b) => a.score - b.score);

  return scored.map((item, idx) => ({
    rank: idx + 1,
    score: item.score,
    analysis: item.analysis,
  }));
}
