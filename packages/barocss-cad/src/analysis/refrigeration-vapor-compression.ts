/**
 * Wave 33 Item 2 (#2455): Vapor-Compression Refrigeration & Heat-Pump Cycle Solver.
 *
 * Implements ASHRAE Handbook / Cengel & Boles Ch. 11 real vapor-compression cycles:
 *   - Tabulated saturation properties for R134a, R410A, R290 (propane), and R717 (ammonia)
 *   - Evaporator superheat, condenser subcooling, and real compressor isentropic efficiency
 *   - Throttling flash-vapor quality x_4, pressure ratio, discharge temperature T_2
 *   - COP_cooling, COP_heating, Carnot efficiency ratio, refrigerant mass flow & compressor displacement
 */

export type RefrigerantType = 'R134a' | 'R410A' | 'R290' | 'R717';

export interface VaporCompressionInput {
  readonly refrigerant: RefrigerantType;
  /** Evaporator saturation temperature T_evap (C). */
  readonly evaporatorTempC: number;
  /** Condenser saturation temperature T_cond (C, > evaporatorTempC). */
  readonly condenserTempC: number;
  /** Target evaporator cooling capacity Q_L (kW, > 0). */
  readonly coolingCapacityKW: number;
  /** Suction superheat above T_evap (K, default 5). */
  readonly superheatK?: number;
  /** Liquid subcooling below T_cond (K, default 5). */
  readonly subcoolingK?: number;
  /** Compressor isentropic efficiency eta_s (0.4..1, default 0.78). */
  readonly compressorIsentropicEfficiency?: number;
  /** Compressor volumetric efficiency eta_v (0.4..1, default 0.85). */
  readonly compressorVolumetricEfficiency?: number;
}

export interface VaporCompressionResult {
  readonly refrigerant: RefrigerantType;
  readonly evaporatorPressureKPa: number;
  readonly condenserPressureKPa: number;
  readonly pressureRatio: number;
  readonly suctionTempC: number;
  readonly dischargeTempC: number;
  readonly enthalpy1KJPerKg: number;
  readonly enthalpy2KJPerKg: number;
  readonly enthalpy3KJPerKg: number;
  readonly enthalpy4KJPerKg: number;
  readonly evaporatorInletQuality: number;
  readonly specificCoolingEffectKJPerKg: number;
  readonly specificCompressorWorkKJPerKg: number;
  readonly refrigerantMassFlowKgPerS: number;
  readonly compressorPowerKW: number;
  readonly condenserHeatRejectionKW: number;
  readonly copCooling: number;
  readonly copHeating: number;
  readonly carnotCopCooling: number;
  readonly secondLawEfficiency: number;
  readonly suctionDisplacementM3PerH: number;
}

interface RefSatRow {
  readonly tempC: number;
  readonly pKPa: number;
  readonly hf: number;
  readonly hg: number;
  readonly sg: number;
  readonly vg: number;
}

interface RefTable {
  readonly cpVapor: number;
  readonly cpLiquid: number;
  readonly rows: readonly RefSatRow[];
}

// ASHRAE / NIST REFPROP saturation anchor tables (kPa, kJ/kg, kJ/(kg·K), m^3/kg)
const REFRIGERANT_TABLES: Readonly<Record<RefrigerantType, RefTable>> = {
  R134a: {
    cpVapor: 0.96,
    cpLiquid: 1.48,
    rows: [
      { tempC: -30, pKPa: 84.4, hf: 161.1, hg: 380.4, sg: 1.751, vg: 0.2259 },
      { tempC: -20, pKPa: 132.7, hf: 173.6, hg: 386.6, sg: 1.741, vg: 0.1474 },
      { tempC: -10, pKPa: 200.6, hf: 186.7, hg: 392.7, sg: 1.733, vg: 0.0996 },
      { tempC: 0, pKPa: 292.8, hf: 200.0, hg: 398.6, sg: 1.727, vg: 0.0693 },
      { tempC: 10, pKPa: 414.6, hf: 213.6, hg: 404.2, sg: 1.722, vg: 0.0494 },
      { tempC: 20, pKPa: 571.7, hf: 227.5, hg: 409.7, sg: 1.718, vg: 0.0360 },
      { tempC: 30, pKPa: 770.2, hf: 241.7, hg: 414.8, sg: 1.714, vg: 0.0266 },
      { tempC: 40, pKPa: 1016.6, hf: 256.4, hg: 419.4, sg: 1.711, vg: 0.0200 },
      { tempC: 50, pKPa: 1317.9, hf: 271.6, hg: 423.4, sg: 1.707, vg: 0.0151 },
      { tempC: 60, pKPa: 1681.8, hf: 287.5, hg: 426.6, sg: 1.702, vg: 0.0114 },
    ],
  },
  R410A: {
    cpVapor: 1.12,
    cpLiquid: 1.85,
    rows: [
      { tempC: -30, pKPa: 270.0, hf: 155.8, hg: 408.2, sg: 1.883, vg: 0.0938 },
      { tempC: -20, pKPa: 399.6, hf: 170.3, hg: 413.1, sg: 1.863, vg: 0.0645 },
      { tempC: -10, pKPa: 573.1, hf: 185.0, hg: 417.5, sg: 1.845, vg: 0.0454 },
      { tempC: 0, pKPa: 798.7, hf: 200.0, hg: 421.2, sg: 1.829, vg: 0.0326 },
      { tempC: 10, pKPa: 1085.7, hf: 215.5, hg: 424.1, sg: 1.813, vg: 0.0238 },
      { tempC: 20, pKPa: 1444.2, hf: 231.5, hg: 426.0, sg: 1.797, vg: 0.0175 },
      { tempC: 30, pKPa: 1885.1, hf: 248.4, hg: 426.6, sg: 1.780, vg: 0.0130 },
      { tempC: 40, pKPa: 2420.7, hf: 266.5, hg: 425.6, sg: 1.761, vg: 0.0096 },
      { tempC: 50, pKPa: 3065.2, hf: 286.6, hg: 422.1, sg: 1.737, vg: 0.0070 },
      { tempC: 60, pKPa: 3836.9, hf: 310.3, hg: 414.2, sg: 1.703, vg: 0.0049 },
    ],
  },
  R290: {
    cpVapor: 1.85,
    cpLiquid: 2.85,
    rows: [
      { tempC: -30, pKPa: 167.7, hf: 129.6, hg: 541.5, sg: 2.437, vg: 0.2586 },
      { tempC: -20, pKPa: 244.4, hf: 152.3, hg: 552.7, sg: 2.418, vg: 0.1815 },
      { tempC: -10, pKPa: 345.4, hf: 175.8, hg: 563.8, sg: 2.402, vg: 0.1306 },
      { tempC: 0, pKPa: 474.5, hf: 200.0, hg: 574.7, sg: 2.388, vg: 0.0960 },
      { tempC: 10, pKPa: 636.6, hf: 225.1, hg: 585.3, sg: 2.375, vg: 0.0718 },
      { tempC: 20, pKPa: 836.2, hf: 251.1, hg: 595.4, sg: 2.364, vg: 0.0545 },
      { tempC: 30, pKPa: 1079.0, hf: 278.2, hg: 605.0, sg: 2.353, vg: 0.0418 },
      { tempC: 40, pKPa: 1369.4, hf: 306.6, hg: 613.8, sg: 2.342, vg: 0.0323 },
      { tempC: 50, pKPa: 1713.3, hf: 336.5, hg: 621.4, sg: 2.330, vg: 0.0251 },
      { tempC: 60, pKPa: 2116.8, hf: 368.4, hg: 627.5, sg: 2.316, vg: 0.0195 },
    ],
  },
  R717: {
    cpVapor: 2.65,
    cpLiquid: 4.75,
    rows: [
      { tempC: -30, pKPa: 119.5, hf: 66.2, hg: 1423.4, sg: 6.069, vg: 0.9630 },
      { tempC: -20, pKPa: 190.2, hf: 110.2, hg: 1437.2, sg: 5.901, vg: 0.6236 },
      { tempC: -10, pKPa: 290.9, hf: 154.9, hg: 1450.2, sg: 5.751, vg: 0.4184 },
      { tempC: 0, pKPa: 429.4, hf: 200.0, hg: 1462.0, sg: 5.616, vg: 0.2892 },
      { tempC: 10, pKPa: 615.0, hf: 245.9, hg: 1472.6, sg: 5.493, vg: 0.2054 },
      { tempC: 20, pKPa: 857.5, hf: 292.6, hg: 1481.7, sg: 5.381, vg: 0.1492 },
      { tempC: 30, pKPa: 1167.2, hf: 340.3, hg: 1489.1, sg: 5.276, vg: 0.1105 },
      { tempC: 40, pKPa: 1555.4, hf: 389.0, hg: 1494.6, sg: 5.177, vg: 0.0831 },
      { tempC: 50, pKPa: 2034.0, hf: 439.1, hg: 1497.9, sg: 5.083, vg: 0.0634 },
      { tempC: 60, pKPa: 2615.6, hf: 490.8, hg: 1498.6, sg: 4.991, vg: 0.0488 },
    ],
  },
};

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function logLerp(a: number, b: number, t: number): number {
  return Math.exp(lerp(Math.log(a), Math.log(b), t));
}

function interpSat(ref: RefrigerantType, tempC: number): RefSatRow {
  const table = REFRIGERANT_TABLES[ref];
  const rows = table.rows;
  const first = rows[0]!;
  const last = rows[rows.length - 1]!;
  if (tempC < first.tempC || tempC > last.tempC) {
    throw new Error(
      `Temperature ${tempC} C out of tabulated range [${first.tempC}, ${last.tempC}] C for ${ref}`,
    );
  }
  let lo = first;
  let hi = last;
  for (let i = 0; i < rows.length - 1; i++) {
    const r0 = rows[i]!;
    const r1 = rows[i + 1]!;
    if (tempC >= r0.tempC && tempC <= r1.tempC) {
      lo = r0;
      hi = r1;
      break;
    }
  }
  const t = hi.tempC === lo.tempC ? 0 : (tempC - lo.tempC) / (hi.tempC - lo.tempC);
  return {
    tempC,
    pKPa: logLerp(lo.pKPa, hi.pKPa, t),
    hf: lerp(lo.hf, hi.hf, t),
    hg: lerp(lo.hg, hi.hg, t),
    sg: lerp(lo.sg, hi.sg, t),
    vg: logLerp(lo.vg, hi.vg, t),
  };
}

export function evaluateVaporCompressionCycle(
  input: VaporCompressionInput,
): VaporCompressionResult {
  const table = REFRIGERANT_TABLES[input.refrigerant];
  if (!table) throw new Error(`Unsupported refrigerant: ${String(input.refrigerant)}`);
  if (input.condenserTempC <= input.evaporatorTempC) {
    throw new Error('condenserTempC must be strictly greater than evaporatorTempC');
  }
  if (input.coolingCapacityKW <= 0) throw new Error('coolingCapacityKW must be positive');

  const sh = input.superheatK ?? 5;
  const sc = input.subcoolingK ?? 5;
  const etaS = input.compressorIsentropicEfficiency ?? 0.78;
  const etaV = input.compressorVolumetricEfficiency ?? 0.85;
  if (sh < 0 || sc < 0) throw new Error('superheatK and subcoolingK must be >= 0');
  if (etaS <= 0 || etaS > 1 || etaV <= 0 || etaV > 1) {
    throw new Error('compressor efficiencies must be in (0, 1]');
  }

  const evap = interpSat(input.refrigerant, input.evaporatorTempC);
  const cond = interpSat(input.refrigerant, input.condenserTempC);

  const tEvapK = input.evaporatorTempC + 273.15;
  const tCondK = input.condenserTempC + 273.15;

  // State 1: Superheated suction vapor leaving evaporator
  const suctionTempC = input.evaporatorTempC + sh;
  const t1K = suctionTempC + 273.15;
  const h1 = evap.hg + table.cpVapor * sh;
  const s1 = evap.sg + table.cpVapor * Math.log(t1K / tEvapK);
  const v1 = evap.vg * (t1K / tEvapK);

  // State 2s -> 2: Isentropic then real compression to condenser pressure
  const t2sK = tCondK * Math.exp((s1 - cond.sg) / table.cpVapor);
  const t2sC = t2sK - 273.15;
  const h2s = cond.hg + table.cpVapor * (t2sC - input.condenserTempC);
  const wIsen = Math.max(1e-3, h2s - h1);
  const wActual = wIsen / etaS;
  const h2 = h1 + wActual;
  const dischargeTempC = input.condenserTempC + (h2 - cond.hg) / table.cpVapor;

  // State 3 -> 4: Subcooled liquid & isenthalpic throttling expansion
  const h3 = cond.hf - table.cpLiquid * sc;
  const h4 = h3;
  const evaporatorInletQuality = Math.max(0, Math.min(1, (h4 - evap.hf) / (evap.hg - evap.hf)));

  const specificCoolingEffectKJPerKg = h1 - h4;
  if (specificCoolingEffectKJPerKg <= 0) {
    throw new Error('Cycle produces non-positive cooling effect at given temperatures');
  }

  const refrigerantMassFlowKgPerS = input.coolingCapacityKW / specificCoolingEffectKJPerKg;
  const compressorPowerKW = refrigerantMassFlowKgPerS * wActual;
  const condenserHeatRejectionKW = refrigerantMassFlowKgPerS * (h2 - h3);

  const copCooling = specificCoolingEffectKJPerKg / wActual;
  const copHeating = (h2 - h3) / wActual;
  const carnotCopCooling = tEvapK / (tCondK - tEvapK);
  const secondLawEfficiency = copCooling / carnotCopCooling;
  const suctionDisplacementM3PerH = ((refrigerantMassFlowKgPerS * v1) / etaV) * 3600;

  return {
    refrigerant: input.refrigerant,
    evaporatorPressureKPa: evap.pKPa,
    condenserPressureKPa: cond.pKPa,
    pressureRatio: cond.pKPa / evap.pKPa,
    suctionTempC,
    dischargeTempC,
    enthalpy1KJPerKg: h1,
    enthalpy2KJPerKg: h2,
    enthalpy3KJPerKg: h3,
    enthalpy4KJPerKg: h4,
    evaporatorInletQuality,
    specificCoolingEffectKJPerKg,
    specificCompressorWorkKJPerKg: wActual,
    refrigerantMassFlowKgPerS,
    compressorPowerKW,
    condenserHeatRejectionKW,
    copCooling,
    copHeating,
    carnotCopCooling,
    secondLawEfficiency,
    suctionDisplacementM3PerH,
  };
}
