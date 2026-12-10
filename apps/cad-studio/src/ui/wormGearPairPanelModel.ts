import {
  checkThroatedWormPair,
  checkWormPair,
  throatedWheelGeom,
  wormDimensions,
  wormWheelSpec,
  type ThroatedPairCheck,
  type WormDimensions,
  type WormPairCheck,
  type WormSpec,
} from '@barocss/cad-parts';

export type WormPairMode = 'throated-za' | 'cylindrical-zi';

export const WORM_PAIR_MODE_OPTIONS: readonly {
  readonly value: WormPairMode;
  readonly label: string;
}[] = [
  { value: 'throated-za', label: 'Throated ZA Worm Wheel' },
  { value: 'cylindrical-zi', label: 'Cylindrical ZI Helical Pair' },
];

export interface WormGearPairInput {
  readonly mode: WormPairMode;
  readonly axialModuleMM: number;
  readonly wormStarts: number;
  readonly wormDiameterMM: number;
  readonly wheelTeeth: number;
  readonly faceWidthMM: number;
  readonly backlashMM: number;
}

export const WORM_GEAR_PAIR_DEFAULTS: WormGearPairInput = {
  mode: 'throated-za',
  axialModuleMM: 2.0,
  wormStarts: 1,
  wormDiameterMM: 20,
  wheelTeeth: 30,
  faceWidthMM: 12,
  backlashMM: 0.12,
};

export interface WormGearPairSummary {
  readonly valid: boolean;
  readonly error?: string;
  readonly mode: WormPairMode;
  readonly ratio: number;
  readonly centerDistanceMM: number;
  readonly leadAngleDeg: number;
  readonly minClearanceMM: number;
  readonly interference: boolean;
  readonly planeCount: number;
  readonly wormDims: WormDimensions | null;
  readonly cylindricalCheck: WormPairCheck | null;
  readonly throatedCheck: ThroatedPairCheck | null;
  readonly schematicSvg: string;
}

function buildWormPairSvg(
  mode: WormPairMode,
  d1: number,
  d2: number,
  centerDist: number,
  leadDeg: number,
  planes: readonly { readonly offset: number; readonly minimumClearance: number; readonly interference: boolean }[],
  interference: boolean,
): string {
  const W = 280;
  const H = 124;
  const scale = 58 / Math.max(20, d1 + d2);
  const r2 = Math.max(14, (d2 * 0.5) * scale);
  const r1 = Math.max(7, (d1 * 0.5) * scale);
  const cx = 74;
  const cy = 62;
  const wy = cy - r2 - r1 * 0.65;

  const planeBars = planes
    .slice(0, 5)
    .map((p, idx) => {
      const y = 26 + idx * 14;
      const col = p.interference ? '#ef4444' : '#22c55e';
      const w = Math.max(6, Math.min(72, Math.abs(p.minimumClearance) * 280));
      return [
        `<text x="142" y="${y + 8}" fill="#94a3b8" font-family="monospace" font-size="7">z=${p.offset.toFixed(1)}</text>`,
        `<rect x="178" y="${y}" width="${w.toFixed(1)}" height="9" rx="1.5" fill="${col}" fill-opacity="0.82"/>`,
        `<text x="${(182 + w).toFixed(1)}" y="${y + 8}" fill="#e2e8f0" font-family="monospace" font-size="6.8">${(p.minimumClearance * 1000).toFixed(0)}um</text>`,
      ].join('');
    })
    .join('');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#0f172a" rx="6"/>`,
    `<text x="10" y="14" fill="#e2e8f0" font-family="monospace" font-size="8.2" font-weight="700">${mode === 'throated-za' ? 'THROATED ZA WORM' : 'ZI CYLINDRICAL WORM'} · γ=${leadDeg.toFixed(1)}°</text>`,
    `<circle cx="${cx}" cy="${cy}" r="${r2.toFixed(1)}" fill="#38bdf8" fill-opacity="0.18" stroke="#38bdf8" stroke-width="1.5"/>`,
    `<circle cx="${cx}" cy="${cy}" r="5" fill="#0f172a" stroke="#94a3b8" stroke-width="1"/>`,
    `<rect x="${(cx - 28).toFixed(1)}" y="${(wy - r1 * 0.55).toFixed(1)}" width="56" height="${(r1 * 1.1).toFixed(1)}" rx="2" fill="#f59e0b" fill-opacity="0.28" stroke="#f59e0b" stroke-width="1.4"/>`,
    planeBars,
    `<text x="10" y="114" fill="${interference ? '#ef4444' : '#22c55e'}" font-family="monospace" font-size="7.4">a=${centerDist.toFixed(2)} mm · ${interference ? 'INTERFERENCE' : 'CLEAR MESH'} (${planes.length} planes)</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateWormGearPairPanel(
  input: WormGearPairInput,
): WormGearPairSummary {
  try {
    const m = Math.max(1, Math.min(8, input.axialModuleMM));
    const starts = Math.max(1, Math.min(4, Math.round(input.wormStarts)));
    const d1 = Math.max(m * 6, Math.min(120, input.wormDiameterMM));
    const teeth = Math.max(18, Math.min(90, Math.round(input.wheelTeeth)));
    const backlash = Math.max(0, Math.min(m * 0.3, input.backlashMM));

    const wormSpec: WormSpec = {
      axialModule: m,
      starts,
      diameter: d1,
      hand: 'right',
      length: Math.max(24, m * 14),
      form: input.mode === 'throated-za' ? 'ZA' : 'ZI',
      toothThicknessReduction: backlash,
    };

    const wormDims = wormDimensions(wormSpec);
    const leadAngleDeg = (wormDims.gamma * 180) / Math.PI;
    const ratio = teeth / starts;

    if (input.mode === 'throated-za') {
      const maxFace = Math.max(4, Math.floor((d1 * 0.5 - m) * 1.35));
      const faceWidth = Math.max(4, Math.min(maxFace, input.faceWidthMM));
      const wheelSpec = {
        worm: wormSpec,
        teeth,
        faceWidth,
        toothThicknessReduction: backlash,
      };
      const geom = throatedWheelGeom(wheelSpec);
      const check = checkThroatedWormPair(wormSpec, wheelSpec, { samples: 16 });
      const minClear = Math.min(...check.planes.map((p) => p.minimumClearance));
      const svg = buildWormPairSvg(
        input.mode,
        d1,
        geom.r2 * 2,
        geom.a,
        leadAngleDeg,
        check.planes,
        check.interference,
      );
      return {
        valid: true,
        mode: input.mode,
        ratio,
        centerDistanceMM: geom.a,
        leadAngleDeg,
        minClearanceMM: minClear,
        interference: check.interference,
        planeCount: check.planes.length,
        wormDims,
        cylindricalCheck: null,
        throatedCheck: check,
        schematicSvg: svg,
      };
    }

    const faceWidth = Math.max(6, Math.min(40, input.faceWidthMM));
    const wheel = wormWheelSpec(wormSpec, {
      teeth,
      faceWidth,
      toothThicknessReduction: backlash,
    });
    const check = checkWormPair(wormSpec, wheel, { samples: 24 });
    const minClear = Math.min(...check.planes.map((p) => p.minimumClearance));
    const d2 = teeth * m;
    const svg = buildWormPairSvg(
      input.mode,
      d1,
      d2,
      check.centerDistance,
      leadAngleDeg,
      check.planes,
      check.interference,
    );
    return {
      valid: true,
      mode: input.mode,
      ratio,
      centerDistanceMM: check.centerDistance,
      leadAngleDeg,
      minClearanceMM: minClear,
      interference: check.interference,
      planeCount: check.planes.length,
      wormDims,
      cylindricalCheck: check,
      throatedCheck: null,
      schematicSvg: svg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      mode: input.mode,
      ratio: 0,
      centerDistanceMM: 0,
      leadAngleDeg: 0,
      minClearanceMM: 0,
      interference: false,
      planeCount: 0,
      wormDims: null,
      cylindricalCheck: null,
      throatedCheck: null,
      schematicSvg: '',
    };
  }
}
