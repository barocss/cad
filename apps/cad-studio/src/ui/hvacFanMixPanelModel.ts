import {
  applyFanAffinityLaws,
  mixMoistAirStreams,
  solveFanSystemOperatingPoint,
  type FanCurvePoint,
  type FanSystemOperatingResult,
  type MoistAirMixResult,
} from '@barocss/cad-cae/multiphysics';

export type HvacFanMixMode = 'fan-curve' | 'pump-curve' | 'air-mix';

export const FAN_UNIT_PRESETS: readonly {
  readonly id: 'rack-blower' | 'ahu-supply' | 'cleanroom-hepa';
  readonly label: string;
  readonly baseRpm: number;
  readonly kSys: number;
  readonly curve: readonly FanCurvePoint[];
}[] = [
  {
    id: 'rack-blower',
    label: 'Server Rack Centrifugal (0.45 m³/s)',
    baseRpm: 1800,
    kSys: 2600,
    curve: [
      { flowM3PerSec: 0, staticPressurePa: 520 },
      { flowM3PerSec: 0.15, staticPressurePa: 470 },
      { flowM3PerSec: 0.3, staticPressurePa: 360 },
      { flowM3PerSec: 0.45, staticPressurePa: 180 },
      { flowM3PerSec: 0.55, staticPressurePa: 20 },
    ],
  },
  {
    id: 'ahu-supply',
    label: 'AHU Duct Supply Fan (1.8 m³/s)',
    baseRpm: 1200,
    kSys: 280,
    curve: [
      { flowM3PerSec: 0, staticPressurePa: 920 },
      { flowM3PerSec: 0.6, staticPressurePa: 840 },
      { flowM3PerSec: 1.2, staticPressurePa: 660 },
      { flowM3PerSec: 1.8, staticPressurePa: 380 },
      { flowM3PerSec: 2.2, staticPressurePa: 80 },
    ],
  },
  {
    id: 'cleanroom-hepa',
    label: 'Cleanroom HEPA Blower (0.9 m³/s)',
    baseRpm: 2400,
    kSys: 1450,
    curve: [
      { flowM3PerSec: 0, staticPressurePa: 1250 },
      { flowM3PerSec: 0.3, staticPressurePa: 1120 },
      { flowM3PerSec: 0.6, staticPressurePa: 880 },
      { flowM3PerSec: 0.9, staticPressurePa: 510 },
      { flowM3PerSec: 1.15, staticPressurePa: 90 },
    ],
  },
];

export interface FanOpInput {
  readonly presetId: 'rack-blower' | 'ahu-supply' | 'cleanroom-hepa';
  readonly speedScalePct: number;
  readonly systemKScalePct: number;
}

export const FAN_OP_DEFAULTS: FanOpInput = {
  presetId: 'rack-blower',
  speedScalePct: 100,
  systemKScalePct: 100,
};

export interface AirMixInput {
  readonly outdoorFlowKgS: number;
  readonly outdoorTempC: number;
  readonly outdoorRhPct: number;
  readonly returnFlowKgS: number;
  readonly returnTempC: number;
  readonly returnRhPct: number;
}

export const AIR_MIX_DEFAULTS: AirMixInput = {
  outdoorFlowKgS: 0.45,
  outdoorTempC: 34,
  outdoorRhPct: 68,
  returnFlowKgS: 1.35,
  returnTempC: 23,
  returnRhPct: 48,
};

export interface FanOpEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly operating: FanSystemOperatingResult | null;
  readonly scaledFlowM3S: number;
  readonly scaledPressurePa: number;
  readonly scaledPowerW: number;
  readonly curveSvg: string;
}

export interface AirMixEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly mix: MoistAirMixResult | null;
  readonly outdoorFractionPct: number;
  readonly mixSvg: string;
}

export function evaluateFanOperatingPoint(input: FanOpInput): FanOpEvalResult {
  const preset =
    FAN_UNIT_PRESETS.find((p) => p.id === input.presetId) ??
    FAN_UNIT_PRESETS[0];
  const speedRatio = Math.max(0.5, Math.min(1.5, input.speedScalePct / 100));
  const kSys = preset.kSys * Math.max(0.4, Math.min(2.5, input.systemKScalePct / 100));

  try {
    const scaledCurve = preset.curve.map((pt) => ({
      flowM3PerSec: pt.flowM3PerSec * speedRatio,
      staticPressurePa: pt.staticPressurePa * speedRatio * speedRatio,
    }));

    const baseOp = solveFanSystemOperatingPoint({
      fanCurvePoints: preset.curve,
      systemResistanceCoeffPaSec2PerM6: kSys,
      fanEfficiency: 0.7,
      motorEfficiency: 0.9,
    });
    const operating = solveFanSystemOperatingPoint({
      fanCurvePoints: scaledCurve,
      systemResistanceCoeffPaSec2PerM6: kSys,
      fanEfficiency: 0.7,
      motorEfficiency: 0.9,
    });

    const aff = applyFanAffinityLaws({
      baseFlowM3PerSec: baseOp.operatingFlowM3PerSec,
      baseStaticPressurePa: baseOp.operatingStaticPressurePa,
      baseShaftPowerW: baseOp.shaftPowerW,
      baseSpeedRPM: preset.baseRpm,
      baseImpellerDiameterMM: 320,
      newSpeedRPM: preset.baseRpm * speedRatio,
    });

    const maxQ = Math.max(
      0.1,
      scaledCurve[scaledCurve.length - 1].flowM3PerSec * 1.05,
    );
    const maxP = Math.max(100, scaledCurve[0].staticPressurePa * 1.1);
    const mx = (q: number) => 28 + (q / maxQ) * 272;
    const my = (p: number) => 122 - Math.min(1, p / maxP) * 88;

    const fanPts = scaledCurve
      .map((pt) => `${mx(pt.flowM3PerSec).toFixed(1)},${my(pt.staticPressurePa).toFixed(1)}`)
      .join(' ');
    const sysPts: string[] = [];
    for (let i = 0; i <= 16; i++) {
      const q = (maxQ * i) / 16;
      const p = kSys * q * q;
      if (p <= maxP * 1.05) {
        sysPts.push(`${mx(q).toFixed(1)},${my(p).toFixed(1)}`);
      }
    }

    const curveSvg = [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 148">`,
      `<rect width="100%" height="100%" fill="#0f172a"/>`,
      `<text x="12" y="16" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">FAN vs DUCT CURVE · ${Math.round(preset.baseRpm * speedRatio)} RPM (${Math.round(speedRatio * 100)}%)</text>`,
      `<rect x="28" y="30" width="272" height="92" fill="#111827" stroke="#334155" stroke-width="1"/>`,
      `<polyline points="${fanPts}" fill="none" stroke="#38bdf8" stroke-width="2"/>`,
      `<polyline points="${sysPts.join(' ')}" fill="none" stroke="#f59e0b" stroke-width="1.6" stroke-dasharray="4,2"/>`,
      `<circle cx="${mx(operating.operatingFlowM3PerSec).toFixed(1)}" cy="${my(operating.operatingStaticPressurePa).toFixed(1)}" r="4.5" fill="#22c55e" stroke="#f8fafc" stroke-width="1.2"/>`,
      `<text x="12" y="139" fill="#94a3b8" font-family="monospace" font-size="8.5">Q*=${operating.operatingFlowM3PerSec.toFixed(3)} m³/s (${Math.round(operating.operatingFlowCfm)} CFM) · ΔP=${operating.operatingStaticPressurePa.toFixed(0)} Pa · ${operating.electricalInputPowerW.toFixed(0)} W</text>`,
      `</svg>`,
    ].join('');

    return {
      valid: true,
      error: null,
      operating,
      scaledFlowM3S: aff.scaledFlowM3PerSec,
      scaledPressurePa: aff.scaledStaticPressurePa,
      scaledPowerW: aff.scaledShaftPowerW,
      curveSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      operating: null,
      scaledFlowM3S: 0,
      scaledPressurePa: 0,
      scaledPowerW: 0,
      curveSvg: '',
    };
  }
}

export function evaluateAirMixing(input: AirMixInput): AirMixEvalResult {
  const mOut = Math.max(0.05, Math.min(20, input.outdoorFlowKgS));
  const mRet = Math.max(0.05, Math.min(20, input.returnFlowKgS));
  const rhOut = Math.max(0.05, Math.min(1, input.outdoorRhPct / 100));
  const rhRet = Math.max(0.05, Math.min(1, input.returnRhPct / 100));

  try {
    const mix = mixMoistAirStreams(
      {
        dryAirMassFlowKgS: mOut,
        state: { dryBulbC: input.outdoorTempC, relativeHumidity: rhOut },
      },
      {
        dryAirMassFlowKgS: mRet,
        state: { dryBulbC: input.returnTempC, relativeHumidity: rhRet },
      },
    );
    const oaPct = (mOut / (mOut + mRet)) * 100;
    const ms = mix.mixedState;

    const mixSvg = [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 132">`,
      `<rect width="100%" height="100%" fill="#0f172a"/>`,
      `<text x="12" y="16" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">ADIABATIC AIR MIXING BOX · ${oaPct.toFixed(0)}% OA</text>`,
      `<rect x="12" y="28" width="90" height="32" rx="3" fill="#1e293b" stroke="#f59e0b" stroke-width="1.2"/>`,
      `<text x="57" y="42" fill="#fde68a" font-family="monospace" font-size="8" text-anchor="middle">OA ${input.outdoorTempC}°C/${input.outdoorRhPct}%</text>`,
      `<text x="57" y="54" fill="#94a3b8" font-family="monospace" font-size="7.5" text-anchor="middle">${mOut.toFixed(2)} kg/s</text>`,
      `<rect x="12" y="70" width="90" height="32" rx="3" fill="#1e293b" stroke="#38bdf8" stroke-width="1.2"/>`,
      `<text x="57" y="84" fill="#bae6fd" font-family="monospace" font-size="8" text-anchor="middle">RA ${input.returnTempC}°C/${input.returnRhPct}%</text>`,
      `<text x="57" y="96" fill="#94a3b8" font-family="monospace" font-size="7.5" text-anchor="middle">${mRet.toFixed(2)} kg/s</text>`,
      `<line x1="102" y1="44" x2="176" y2="65" stroke="#f59e0b" stroke-width="1.6"/>`,
      `<line x1="102" y1="86" x2="176" y2="65" stroke="#38bdf8" stroke-width="1.6"/>`,
      `<rect x="176" y="42" width="132" height="46" rx="4" fill="#064e3b" stroke="#22c55e" stroke-width="1.5"/>`,
      `<text x="242" y="59" fill="#86efac" font-family="monospace" font-size="9" font-weight="bold" text-anchor="middle">MIX ${ms.dryBulbC.toFixed(1)}°C · ${(ms.relativeHumidity * 100).toFixed(0)}% RH</text>`,
      `<text x="242" y="75" fill="#d1fae5" font-family="monospace" font-size="8" text-anchor="middle">h=${ms.enthalpyKjPerKgDa.toFixed(1)} kJ/kg · W=${(ms.humidityRatioKgPerKg * 1000).toFixed(1)}g/kg</text>`,
      `<text x="12" y="122" fill="#94a3b8" font-family="monospace" font-size="8.5">Total ${mix.totalDryAirMassFlowKgS.toFixed(2)} kg/s · DewPt ${ms.dewPointC.toFixed(1)}°C · WetBulb ${ms.wetBulbC.toFixed(1)}°C</text>`,
      `</svg>`,
    ].join('');

    return {
      valid: true,
      error: null,
      mix,
      outdoorFractionPct: oaPct,
      mixSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      mix: null,
      outdoorFractionPct: 0,
      mixSvg: '',
    };
  }
}
