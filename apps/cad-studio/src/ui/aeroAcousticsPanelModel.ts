import {
  analyzeExpansionChamberMuffler,
  analyzeFiniteWingAero,
  analyzeHelmholtzResonator,
  generateNaca4Airfoil,
  type ExpansionChamberResult,
  type FiniteWingAeroResult,
  type HelmholtzResonatorResult,
  type Naca4AirfoilResult,
  type NeckEndCondition,
} from '@barocss/cad-cae/multiphysics';
import { starterDoc, type StudioDoc } from '@barocss/cad-model/doc';

export interface SelectOption<T extends string> {
  readonly value: T;
  readonly label: string;
}

export interface WingAeroPreset {
  readonly id: string;
  readonly label: string;
  readonly nacaCode: string;
  readonly spanM: number;
  readonly meanChordM: number;
  readonly angleOfAttackDeg: number;
  readonly airspeedMPerSec: number;
  readonly oswaldEfficiencyE: number;
}

export interface MufflerPreset {
  readonly id: string;
  readonly label: string;
  readonly pipeDiameterMM: number;
  readonly chamberDiameterMM: number;
  readonly chamberLengthMM: number;
  readonly gasTempC: number;
  readonly helmholtzVolumeL: number;
  readonly helmholtzNeckDiaMM: number;
  readonly helmholtzNeckLenMM: number;
  readonly endCondition: NeckEndCondition;
}

export const NACA_CODE_OPTIONS: readonly SelectOption<string>[] = [
  { value: '2412', label: 'NACA 2412 (Classic General Aviation · 2% Camber)' },
  { value: '4415', label: 'NACA 4415 (High-Lift UAV Wing · 4% Camber)' },
  { value: '0012', label: 'NACA 0012 (Symmetric Fin / Stabilizer · 12% t/c)' },
  { value: '6412', label: 'NACA 6412 (High-Camber Sailplane / Drone)' },
];

export const WING_AERO_PRESETS: readonly WingAeroPreset[] = [
  {
    id: 'uav-cruise-2412',
    label: 'Fixed-Wing UAV Cruise (NACA 2412 · 2.4 m)',
    nacaCode: '2412',
    spanM: 2.4,
    meanChordM: 0.28,
    angleOfAttackDeg: 3.5,
    airspeedMPerSec: 26,
    oswaldEfficiencyE: 0.85,
  },
  {
    id: 'glider-high-ar-4415',
    label: 'High-AR Sailplane (NACA 4415 · 6.0 m)',
    nacaCode: '4415',
    spanM: 6.0,
    meanChordM: 0.35,
    angleOfAttackDeg: 2.0,
    airspeedMPerSec: 22,
    oswaldEfficiencyE: 0.92,
  },
  {
    id: 'tail-fin-0012',
    label: 'Symmetric Stabilizer (NACA 0012 · 1.2 m)',
    nacaCode: '0012',
    spanM: 1.2,
    meanChordM: 0.22,
    angleOfAttackDeg: 4.0,
    airspeedMPerSec: 42,
    oswaldEfficiencyE: 0.82,
  },
];

export const MUFFLER_PRESETS: readonly MufflerPreset[] = [
  {
    id: 'exhaust-reactive',
    label: 'Automotive Reactive Exhaust (Ø50 → Ø160 · 420 mm)',
    pipeDiameterMM: 50,
    chamberDiameterMM: 160,
    chamberLengthMM: 420,
    gasTempC: 350,
    helmholtzVolumeL: 1.8,
    helmholtzNeckDiaMM: 34,
    helmholtzNeckLenMM: 90,
    endCondition: 'both-flanged',
  },
  {
    id: 'hvac-silencer',
    label: 'HVAC Blower Silencer (Ø100 → Ø260 · 550 mm)',
    pipeDiameterMM: 100,
    chamberDiameterMM: 260,
    chamberLengthMM: 550,
    gasTempC: 25,
    helmholtzVolumeL: 4.5,
    helmholtzNeckDiaMM: 52,
    helmholtzNeckLenMM: 75,
    endCondition: 'one-flanged',
  },
  {
    id: 'compressor-intake',
    label: 'Compressor Intake Muffler (Ø40 → Ø140 · 300 mm)',
    pipeDiameterMM: 40,
    chamberDiameterMM: 140,
    chamberLengthMM: 300,
    gasTempC: 40,
    helmholtzVolumeL: 0.9,
    helmholtzNeckDiaMM: 28,
    helmholtzNeckLenMM: 65,
    endCondition: 'both-flanged',
  },
];

const TL_FREQ_GRID_COUNT = 60;

export interface WingAeroReport {
  readonly airfoil: Naca4AirfoilResult;
  readonly wing: FiniteWingAeroResult;
}

export interface AcousticMufflerReport {
  readonly chamber: ExpansionChamberResult;
  readonly helmholtz: HelmholtzResonatorResult;
}

export function runWingAeroCalc(input: {
  readonly nacaCode: string;
  readonly spanM: number;
  readonly meanChordM: number;
  readonly angleOfAttackDeg: number;
  readonly airspeedMPerSec: number;
  readonly oswaldEfficiencyE: number;
}): WingAeroReport {
  const code = /^\d{4}$/.test(input.nacaCode.trim()) ? input.nacaCode.trim() : '2412';
  const airfoil = generateNaca4Airfoil({
    code,
    chordMM: Math.max(20, input.meanChordM * 1000),
    panelCountPerSide: 28,
    closedTrailingEdge: true,
  });
  const wing = analyzeFiniteWingAero({
    nacaCode: code,
    spanM: Math.max(0.2, input.spanM),
    meanChordM: Math.max(0.05, input.meanChordM),
    angleOfAttackDeg: Math.max(-12, Math.min(18, input.angleOfAttackDeg)),
    airspeedMPerSec: Math.max(2, input.airspeedMPerSec),
    oswaldEfficiencyE: Math.max(0.4, Math.min(1.0, input.oswaldEfficiencyE)),
  });
  return { airfoil, wing };
}

export function runAcousticMufflerCalc(input: {
  readonly pipeDiameterMM: number;
  readonly chamberDiameterMM: number;
  readonly chamberLengthMM: number;
  readonly gasTempC: number;
  readonly helmholtzVolumeL: number;
  readonly helmholtzNeckDiaMM: number;
  readonly helmholtzNeckLenMM: number;
  readonly endCondition: NeckEndCondition;
}): AcousticMufflerReport {
  const pipeM = Math.max(0.015, input.pipeDiameterMM / 1000);
  const chamberM = Math.max(pipeM + 0.015, input.chamberDiameterMM / 1000);
  const lenM = Math.max(0.05, input.chamberLengthMM / 1000);

  const freqs: number[] = [];
  for (let i = 1; i <= TL_FREQ_GRID_COUNT; i++) {
    freqs.push(i * 25);
  }

  const chamber = analyzeExpansionChamberMuffler({
    pipeDiameterM: pipeM,
    chamberDiameterM: chamberM,
    chamberLengthM: lenM,
    gasTempC: input.gasTempC,
    evalFrequenciesHz: freqs,
  });

  const helmholtz = analyzeHelmholtzResonator({
    cavityVolumeM3: Math.max(0.0001, input.helmholtzVolumeL / 1000),
    neckDiameterM: Math.max(0.008, input.helmholtzNeckDiaMM / 1000),
    neckLengthM: Math.max(0.005, input.helmholtzNeckLenMM / 1000),
    endCondition: input.endCondition,
    mainDuctDiameterM: pipeM,
    gasTempC: input.gasTempC,
    evalFrequenciesHz: freqs,
  });

  return { chamber, helmholtz };
}

/** Builds a real watertight 3D extruded NACA airfoil wing StudioDoc ready to commit into the viewport. */
export function buildNacaWingStudioDoc(
  nacaCode: string,
  chordMM: number,
  extrudeSpanMM: number,
): StudioDoc {
  const safeCode = /^\d{4}$/.test(nacaCode.trim()) ? nacaCode.trim() : '2412';
  const safeChord = Math.max(30, Math.min(400, chordMM));
  const safeSpan = Math.max(40, Math.min(600, extrudeSpanMM));
  const airfoil = generateNaca4Airfoil({
    code: safeCode,
    chordMM: safeChord,
    panelCountPerSide: 20,
    closedTrailingEdge: true,
  });
  const raw = airfoil.closedContour;
  const pts: [number, number][] = [];
  for (let i = 0; i < raw.length; i++) {
    const [x, y] = raw[i];
    if (pts.length > 0) {
      const prev = pts[pts.length - 1];
      if (Math.hypot(x - prev[0], y - prev[1]) < 1e-3) continue;
    }
    pts.push([Number(x.toFixed(3)), Number(y.toFixed(3))]);
  }
  if (pts.length > 2) {
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-3) {
      pts.pop();
    }
  }

  const base = starterDoc();
  return {
    ...base,
    nodes: [
      {
        kind: 'sketch',
        id: 'naca_airfoil_sketch',
        profile: 'polygon',
        points: pts,
      },
      {
        kind: 'extrude',
        id: 'naca_wing_solid',
        sketch: 0,
        height: safeSpan,
      },
    ],
  };
}

/** Builds a dark Precision Graphite & Cobalt NACA airfoil contour + camber line SVG. */
export function buildAirfoilProfileSvg(airfoil: Naca4AirfoilResult): string {
  const W = 320;
  const H = 112;
  const padX = 18;
  const cy = H / 2 + 6;
  const scale = (W - 2 * padX) / Math.max(airfoil.chordMM, 1);

  const mapPt = ([x, y]: readonly [number, number]) =>
    `${(padX + x * scale).toFixed(1)},${(cy - y * scale).toFixed(1)}`;

  const polyPts = airfoil.closedContour.map(mapPt).join(' ');
  const camberPts = airfoil.camberLine.map(mapPt).join(' ');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#141820" rx="4"/>`,
    `<line x1="${padX}" y1="${cy}" x2="${W - padX}" y2="${cy}" stroke="#334155" stroke-dasharray="3 3" stroke-width="1"/>`,
    `<polygon points="${polyPts}" fill="rgba(59,130,246,0.18)" stroke="#60a5fa" stroke-width="1.6"/>`,
    `<polyline fill="none" stroke="#93c5fd" stroke-dasharray="3 2" stroke-width="1.1" points="${camberPts}"/>`,
    `<text x="10" y="13" fill="#94a3b8" font-family="ui-monospace,monospace" font-size="9">NACA ${airfoil.code} · t/c ${(airfoil.thicknessRatio * 100).toFixed(0)}%</text>`,
    `<text x="${W - 10}" y="13" text-anchor="end" fill="#60a5fa" font-family="ui-monospace,monospace" font-size="9">αL0 ${airfoil.zeroLiftAngleDeg.toFixed(2)}° · Cm ${airfoil.pitchingMomentCmAc.toFixed(3)}</text>`,
    `</svg>`,
  ].join('');
}

/** Builds a dark Precision Graphite & Cobalt acoustic muffler Transmission Loss dB spectrum SVG. */
export function buildAcousticTlSpectrumSvg(report: AcousticMufflerReport): string {
  const W = 320;
  const H = 122;
  const padL = 26;
  const padR = 12;
  const padT = 18;
  const padB = 18;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxF = report.chamber.spectrum[report.chamber.spectrum.length - 1]?.frequencyHz ?? 1500;
  const maxDb = 35;

  const toPts = (spec: readonly { readonly frequencyHz: number; readonly transmissionLossDb: number }[]) =>
    spec
      .map((p) => {
        const x = padL + (p.frequencyHz / maxF) * plotW;
        const y = padT + (1 - Math.min(maxDb, Math.max(0, p.transmissionLossDb)) / maxDb) * plotH;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#141820" rx="4"/>`,
    `<line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="#334155" stroke-width="1"/>`,
    `<polyline fill="none" stroke="#60a5fa" stroke-width="1.6" points="${toPts(report.chamber.spectrum)}"/>`,
    `<polyline fill="none" stroke="#34d399" stroke-width="1.3" stroke-dasharray="3 2" points="${toPts(report.helmholtz.spectrum)}"/>`,
    `<text x="10" y="13" fill="#94a3b8" font-family="ui-monospace,monospace" font-size="9">TL(f) dB · Chamber (Blue) / Helmholtz (Green)</text>`,
    `<text x="${padL}" y="${H - 4}" fill="#94a3b8" font-family="ui-monospace,monospace" font-size="8.5">0 Hz</text>`,
    `<text x="${W - padR}" y="${H - 4}" text-anchor="end" fill="#94a3b8" font-family="ui-monospace,monospace" font-size="8.5">${maxF} Hz</text>`,
    `</svg>`,
  ].join('');
}
