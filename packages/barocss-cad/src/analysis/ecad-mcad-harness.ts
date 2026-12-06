// #1565: ECAD–MCAD Bidirectional Co-Design — PCB Clearance, Thermal Path & 3D Wire Harness Routing
import type { Point } from '../types.js';

export type Vec3Tuple = Readonly<Point>;

export interface PcbComponentBox {
  readonly refDes: string;
  readonly minMM: Vec3Tuple;
  readonly maxMM: Vec3Tuple;
  readonly powerW?: number;
  readonly maxJunctionTempC?: number;
}

export interface EnclosureKeepoutBox {
  readonly id: string;
  readonly minMM: Vec3Tuple;
  readonly maxMM: Vec3Tuple;
}

export interface EcadClearanceFinding {
  readonly refDes: string;
  readonly keepoutId: string;
  readonly clearanceMM: number;
  readonly minRequiredMM: number;
  readonly pass: boolean;
}

export interface ThermalViaPathResult {
  readonly refDes: string;
  readonly powerW: number;
  readonly rThermalCPerW: number;
  readonly estimatedTempC: number;
  readonly marginC: number;
  readonly pass: boolean;
}

export interface WireHarnessSpec {
  readonly id: string;
  readonly from: Vec3Tuple;
  readonly to: Vec3Tuple;
  readonly waypoints?: readonly Vec3Tuple[];
  readonly outerDiameterMM: number;
  readonly minBendRadiusMM: number;
}

export interface RoutedWireHarness {
  readonly id: string;
  readonly polylineMM: readonly Vec3Tuple[];
  readonly totalLengthMM: number;
  readonly bendCount: number;
  readonly minObservedBendRadiusMM: number;
  readonly bendRadiusOk: boolean;
}

function aabbDistance(aMin: Vec3Tuple, aMax: Vec3Tuple, bMin: Vec3Tuple, bMax: Vec3Tuple): number {
  const dx = Math.max(0, Math.max(aMin[0] - bMax[0], bMin[0] - aMax[0]));
  const dy = Math.max(0, Math.max(aMin[1] - bMax[1], bMin[1] - aMax[1]));
  const dz = Math.max(0, Math.max(aMin[2] - bMax[2], bMin[2] - aMax[2]));
  if (dx === 0 && dy === 0 && dz === 0) {
    // Intersecting: return negative penetration depth
    const ox = Math.min(aMax[0], bMax[0]) - Math.max(aMin[0], bMin[0]);
    const oy = Math.min(aMax[1], bMax[1]) - Math.max(aMin[1], bMin[1]);
    const oz = Math.min(aMax[2], bMax[2]) - Math.max(aMin[2], bMin[2]);
    return -Math.min(ox, oy, oz);
  }
  return Math.hypot(dx, dy, dz);
}

/**
 * Checks 3D clearances between PCB components and mechanical enclosure keepout volumes.
 */
export function checkPcbEnclosureClearance(
  components: readonly PcbComponentBox[],
  keepouts: readonly EnclosureKeepoutBox[],
  minClearanceMM = 1.0,
): readonly EcadClearanceFinding[] {
  const findings: EcadClearanceFinding[] = [];
  for (const comp of components) {
    for (const ko of keepouts) {
      const dist = Math.round(aabbDistance(comp.minMM, comp.maxMM, ko.minMM, ko.maxMM) * 1e3) / 1e3;
      findings.push({
        refDes: comp.refDes,
        keepoutId: ko.id,
        clearanceMM: dist,
        minRequiredMM: minClearanceMM,
        pass: dist >= minClearanceMM - 1e-6,
      });
    }
  }
  return findings;
}

/**
 * Evaluates 1D conduction thermal resistance from a PCB hot component through thermal vias
 * and TIM pad into a mechanical heatsink/enclosure wall.
 */
export function analyzePcbThermalPath(
  comp: PcbComponentBox,
  options: {
    readonly ambientTempC?: number;
    readonly viaCount?: number;
    readonly pcbThicknessMM?: number;
    readonly timThicknessMM?: number;
    readonly timConductivityWPerMK?: number;
  } = {},
): ThermalViaPathResult {
  const ambient = options.ambientTempC ?? 25;
  const powerW = comp.powerW ?? 0;
  const maxTemp = comp.maxJunctionTempC ?? 105;
  const viaCount = Math.max(1, options.viaCount ?? 9);
  const pcbThickM = (options.pcbThicknessMM ?? 1.6) * 1e-3;
  const timThickM = (options.timThicknessMM ?? 1.0) * 1e-3;
  const kTim = options.timConductivityWPerMK ?? 3.0;
  const padAreaM2 = Math.max(1e-6, (comp.maxMM[0] - comp.minMM[0]) * (comp.maxMM[1] - comp.minMM[1]) * 1e-6);

  // Copper thermal via wall area (~0.3 mm drill, 25 um plating)
  const kCu = 385;
  const viaCopperAreaM2 = Math.PI * 0.3e-3 * 25e-6;
  const rVias = pcbThickM / (viaCount * kCu * viaCopperAreaM2);
  const rTim = timThickM / (kTim * padAreaM2);
  const rSpread = 1.5; // enclosure convective/spreading baseline C/W
  const rTotal = Math.round((rVias + rTim + rSpread) * 1e3) / 1e3;
  const estimatedTempC = Math.round((ambient + powerW * rTotal) * 1e2) / 1e2;
  const marginC = Math.round((maxTemp - estimatedTempC) * 1e2) / 1e2;

  return {
    refDes: comp.refDes,
    powerW,
    rThermalCPerW: rTotal,
    estimatedTempC,
    marginC,
    pass: estimatedTempC <= maxTemp,
  };
}

/**
 * Routes a 3D wire harness with Manhattan-filleted corners and checks minimum bend radius compliance.
 */
export function routeWireHarness3D(spec: WireHarnessSpec): RoutedWireHarness {
  const pts: Vec3Tuple[] = [spec.from, ...(spec.waypoints ?? []), spec.to];
  let totalLen = 0;
  let minRadius = Infinity;
  let bendCount = 0;

  for (let i = 0; i < pts.length - 1; i++) {
    totalLen += Math.hypot(
      pts[i + 1][0] - pts[i][0],
      pts[i + 1][1] - pts[i][1],
      pts[i + 1][2] - pts[i][2],
    );
  }
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1];
    const l1 = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const l2 = Math.hypot(c[0] - b[0], c[1] - b[1], c[2] - b[2]);
    if (l1 > 1e-6 && l2 > 1e-6) {
      bendCount++;
      // Max inscribed circular fillet radius supported by adjacent segments
      const maxFilletR = 0.5 * Math.min(l1, l2);
      minRadius = Math.min(minRadius, maxFilletR);
    }
  }
  const effectiveMinR = bendCount === 0 ? Infinity : Math.round(minRadius * 1e3) / 1e3;
  return {
    id: spec.id,
    polylineMM: pts,
    totalLengthMM: Math.round(totalLen * 1e3) / 1e3,
    bendCount,
    minObservedBendRadiusMM: effectiveMinR,
    bendRadiusOk: effectiveMinR >= spec.minBendRadiusMM - 1e-6,
  };
}
