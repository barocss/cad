import {
  analyzeQuarterWaveStub,
  type QuarterWaveStubResult,
} from '@barocss/cad-cae/multiphysics';

export type QuarterWavePresetId = 'exhaust-drone' | 'hvac-blade-tone' | 'compressor-line';

export interface QuarterWavePreset {
  readonly id: QuarterWavePresetId;
  readonly label: string;
  readonly stubLengthMM: number;
  readonly stubDiaMM: number;
  readonly mainDuctDiaMM: number;
  readonly gasTempC: number;
}

export const QUARTER_WAVE_PRESETS: readonly QuarterWavePreset[] = [
  {
    id: 'exhaust-drone',
    label: 'Exhaust 120 Hz Drone Stub',
    stubLengthMM: 740,
    stubDiaMM: 50,
    mainDuctDiaMM: 60,
    gasTempC: 180,
  },
  {
    id: 'hvac-blade-tone',
    label: 'HVAC Fan Blade-Pass Stub',
    stubLengthMM: 280,
    stubDiaMM: 90,
    mainDuctDiaMM: 160,
    gasTempC: 22,
  },
  {
    id: 'compressor-line',
    label: 'Compressor Discharge 350 Hz',
    stubLengthMM: 245,
    stubDiaMM: 38,
    mainDuctDiaMM: 48,
    gasTempC: 65,
  },
] as const;

export interface QuarterWaveInput {
  readonly presetId: QuarterWavePresetId;
  readonly stubLengthMM: number;
  readonly stubDiaMM: number;
  readonly mainDuctDiaMM: number;
  readonly gasTempC: number;
}

export const QUARTER_WAVE_DEFAULTS: Readonly<QuarterWaveInput> = {
  presetId: 'exhaust-drone',
  stubLengthMM: 740,
  stubDiaMM: 50,
  mainDuctDiaMM: 60,
  gasTempC: 180,
};

export interface QuarterWaveEvaluation {
  readonly valid: boolean;
  readonly error: string | null;
  readonly result: QuarterWaveStubResult | null;
  readonly f1Hz: number;
  readonly f2Hz: number;
  readonly f3Hz: number;
  readonly spectrumSvg: string;
}

export function getQuarterWavePreset(
  id: QuarterWavePresetId,
): QuarterWavePreset {
  return (
    QUARTER_WAVE_PRESETS.find((p) => p.id === id) ?? QUARTER_WAVE_PRESETS[0]
  );
}

function renderStubSpectrumSvg(res: QuarterWaveStubResult): string {
  const W = 330;
  const H = 148;
  const x0 = 34;
  const x1 = W - 14;
  const y0 = 24;
  const y1 = H - 26;
  const plotW = x1 - x0;
  const plotH = y1 - y0;

  const fMax = Math.max(
    100,
    (res.harmonicFrequenciesHz[2] ?? res.harmonicFrequenciesHz[0] ?? 500) * 1.15,
  );
  const tlMax = 45;
  const pts = res.spectrum
    .map((s) => {
      const sx = x0 + Math.min(1, s.frequencyHz / fMax) * plotW;
      const sy = y1 - (Math.min(tlMax, s.transmissionLossDb) / tlMax) * plotH;
      return `${sx.toFixed(1)},${sy.toFixed(1)}`;
    })
    .join(' ');

  const markers = res.harmonicFrequenciesHz
    .slice(0, 3)
    .map((fh, idx) => {
      const mx = x0 + Math.min(1, fh / fMax) * plotW;
      return [
        `<line x1="${mx.toFixed(1)}" y1="${y0}" x2="${mx.toFixed(1)}" y2="${y1}" stroke="#f59e0b" stroke-width="0.9" stroke-dasharray="3,2"/>`,
        `<text x="${mx.toFixed(1)}" y="${y0 + 9 + idx * 9}" text-anchor="middle" fill="#fbbf24" font-family="monospace" font-size="7.5">f${2 * idx + 1} ${fh.toFixed(0)}Hz</text>`,
      ].join('');
    })
    .join('');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="10" y="15" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">QUARTER-WAVE SIDE-BRANCH TL(f) · c=${res.speedOfSoundMs.toFixed(0)} m/s</text>`,
    `<line x1="${x0}" y1="${y0}" x2="${x0}" y2="${y1}" stroke="#475569" stroke-width="1"/>`,
    `<line x1="${x0}" y1="${y1}" x2="${x1}" y2="${y1}" stroke="#475569" stroke-width="1"/>`,
    markers,
    `<polyline points="${pts}" fill="none" stroke="#38bdf8" stroke-width="1.8" stroke-linejoin="round"/>`,
    `<text x="${x0 - 4}" y="${y0 + 5}" text-anchor="end" fill="#94a3b8" font-family="monospace" font-size="8">${tlMax}dB</text>`,
    `<text x="${x0 - 4}" y="${y1}" text-anchor="end" fill="#94a3b8" font-family="monospace" font-size="8">0</text>`,
    `<text x="${x0}" y="${y1 + 11}" fill="#94a3b8" font-family="monospace" font-size="8">0 Hz</text>`,
    `<text x="${x1}" y="${y1 + 11}" text-anchor="end" fill="#94a3b8" font-family="monospace" font-size="8">${fMax.toFixed(0)} Hz</text>`,
    `<text x="10" y="${H - 5}" fill="#cbd5e1" font-family="monospace" font-size="8">L_eff ${(res.effectiveLengthM * 1000).toFixed(1)} mm · Odd Harmonics f₁ / 3f₁ / 5f₁</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateQuarterWaveStub(
  input: QuarterWaveInput,
): QuarterWaveEvaluation {
  const lenM = Math.max(0.02, input.stubLengthMM / 1000);
  const stubM = Math.max(0.008, input.stubDiaMM / 1000);
  const ductM = Math.max(0.012, input.mainDuctDiaMM / 1000);

  try {
    const probe = analyzeQuarterWaveStub({
      stubLengthM: lenM,
      stubDiameterM: stubM,
      mainDuctDiameterM: ductM,
      gasTempC: input.gasTempC,
      harmonicCount: 3,
    });
    const fMax = (probe.harmonicFrequenciesHz[2] ?? 500) * 1.15;
    const sweepFreqs: number[] = [];
    const nPts = 72;
    for (let i = 1; i <= nPts; i++) {
      sweepFreqs.push((i / nPts) * fMax);
    }
    const result = analyzeQuarterWaveStub({
      stubLengthM: lenM,
      stubDiameterM: stubM,
      mainDuctDiameterM: ductM,
      gasTempC: input.gasTempC,
      harmonicCount: 3,
      evalFrequenciesHz: sweepFreqs,
    });

    return {
      valid: true,
      error: null,
      result,
      f1Hz: result.harmonicFrequenciesHz[0] ?? 0,
      f2Hz: result.harmonicFrequenciesHz[1] ?? 0,
      f3Hz: result.harmonicFrequenciesHz[2] ?? 0,
      spectrumSvg: renderStubSpectrumSvg(result),
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      result: null,
      f1Hz: 0,
      f2Hz: 0,
      f3Hz: 0,
      spectrumSvg: '',
    };
  }
}
