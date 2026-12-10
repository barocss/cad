import {
  buildLbmCollideStreamWgsl,
  solveLbmCfd2D,
  solveThermalConduction3D,
  THERMAL_MATERIALS,
  type LbmCfd2DResult,
  type ThermalConductionResult,
  type ThermalMaterialId,
} from '@barocss/cad-cae/thermal';

export type ThermalCfdMode = 'thermal-3d' | 'lbm-cfd';
export type ThermalPresetId = 'pcb-power-ic' | 'copper-busbar' | 'fr4-hotspot';
export type LbmPresetId = 'cylinder-wake' | 'fin-array' | 'baffle-channel';
export type LbmFieldView = 'speed' | 'vorticity';

export interface ThermalPresetSpec {
  readonly id: ThermalPresetId;
  readonly label: string;
  readonly material: ThermalMaterialId;
  readonly boundsMM: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
  ];
  readonly sourceBoundsMM: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
  ];
  readonly defaultPowerW: number;
  readonly defaultConvH: number;
  readonly ambientC: number;
}

export const THERMAL_3D_PRESETS: readonly ThermalPresetSpec[] = [
  {
    id: 'pcb-power-ic',
    label: 'Power IC Heatsink (60×40×8 mm)',
    material: 'aluminum-6061',
    boundsMM: [
      [0, 0, 0],
      [60, 40, 8],
    ],
    sourceBoundsMM: [
      [22, 12, 0],
      [38, 28, 3],
    ],
    defaultPowerW: 24,
    defaultConvH: 45,
    ambientC: 25,
  },
  {
    id: 'copper-busbar',
    label: 'Copper Cold Plate (80×40×10 mm)',
    material: 'copper',
    boundsMM: [
      [0, 0, 0],
      [80, 40, 10],
    ],
    sourceBoundsMM: [
      [25, 10, 0],
      [55, 30, 4],
    ],
    defaultPowerW: 55,
    defaultConvH: 85,
    ambientC: 25,
  },
  {
    id: 'fr4-hotspot',
    label: 'FR-4 PCB Hotspot (50×50×4 mm)',
    material: 'fr4',
    boundsMM: [
      [0, 0, 0],
      [50, 50, 4],
    ],
    sourceBoundsMM: [
      [18, 18, 0],
      [32, 32, 2],
    ],
    defaultPowerW: 2.2,
    defaultConvH: 18,
    ambientC: 25,
  },
];

export const THERMAL_MATERIAL_OPTIONS: readonly {
  readonly value: ThermalMaterialId;
  readonly label: string;
}[] = [
  { value: 'aluminum-6061', label: 'Al 6061-T6 (167 W/m·K)' },
  { value: 'copper', label: 'Copper C110 (398 W/m·K)' },
  { value: 'steel-a36', label: 'Steel A36 (50 W/m·K)' },
  { value: 'stainless-304', label: 'SS 304 (16.2 W/m·K)' },
  { value: 'fr4', label: 'FR-4 PCB (0.30 W/m·K)' },
  { value: 'abs', label: 'ABS Polymer (0.20 W/m·K)' },
];

export const LBM_OBSTACLE_PRESETS: readonly {
  readonly id: LbmPresetId;
  readonly label: string;
  readonly defaultInletU: number;
  readonly defaultViscosity: number;
}[] = [
  {
    id: 'cylinder-wake',
    label: 'Cylinder Bluff Wake (D2Q9)',
    defaultInletU: 0.08,
    defaultViscosity: 0.02,
  },
  {
    id: 'fin-array',
    label: 'Dual Cooling Fins (D2Q9)',
    defaultInletU: 0.075,
    defaultViscosity: 0.025,
  },
  {
    id: 'baffle-channel',
    label: 'Staggered Baffle Channel',
    defaultInletU: 0.065,
    defaultViscosity: 0.028,
  },
];

export interface Thermal3DInput {
  readonly presetId: ThermalPresetId;
  readonly material: ThermalMaterialId;
  readonly powerW: number;
  readonly convH: number;
  readonly ambientC: number;
}

export const THERMAL_3D_DEFAULTS: Thermal3DInput = {
  presetId: 'pcb-power-ic',
  material: 'aluminum-6061',
  powerW: 24,
  convH: 45,
  ambientC: 25,
};

export interface LbmCfdInput {
  readonly presetId: LbmPresetId;
  readonly inletVelocityLU: number;
  readonly viscosityLU: number;
  readonly steps: number;
  readonly field: LbmFieldView;
}

export const LBM_CFD_DEFAULTS: LbmCfdInput = {
  presetId: 'cylinder-wake',
  inletVelocityLU: 0.08,
  viscosityLU: 0.02,
  steps: 180,
  field: 'speed',
};

const THERMAL_GRID_RES: readonly [number, number, number] = [16, 12, 4];
const LBM_NX = 44;
const LBM_NY = 20;

export interface Thermal3DEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly materialName: string;
  readonly conductivityWPerMK: number;
  readonly result: ThermalConductionResult | null;
  readonly deltaTC: number;
  readonly thermalResistanceKPerW: number;
  readonly sliceSvg: string;
}

export interface LbmCfdEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly result: LbmCfd2DResult | null;
  readonly fieldSvg: string;
  readonly wgslChars: number;
  readonly wgslSnippet: string;
}

function heatColor(tNorm: number): string {
  const t = Math.max(0, Math.min(1, tNorm));
  if (t < 0.33) {
    const u = t / 0.33;
    const r = Math.round(15 + u * 95);
    const g = Math.round(35 + u * 45);
    const b = Math.round(115 + u * 80);
    return `rgb(${r},${g},${b})`;
  }
  if (t < 0.67) {
    const u = (t - 0.33) / 0.34;
    const r = Math.round(110 + u * 130);
    const g = Math.round(80 + u * 55);
    const b = Math.round(195 - u * 155);
    return `rgb(${r},${g},${b})`;
  }
  const u = (t - 0.67) / 0.33;
  const r = Math.round(240 + u * 15);
  const g = Math.round(135 + u * 115);
  const b = Math.round(40 + u * 145);
  return `rgb(${r},${g},${b})`;
}

function velocityColor(tNorm: number): string {
  const t = Math.max(0, Math.min(1, tNorm));
  const r = Math.round(15 + t * 235);
  const g = Math.round(30 + Math.sin(t * Math.PI) * 185 + t * 40);
  const b = Math.round(90 + (1 - t) * 140);
  return `rgb(${Math.min(255, r)},${Math.min(255, g)},${Math.min(255, b)})`;
}

function vorticityColor(vNorm: number): string {
  const v = Math.max(-1, Math.min(1, vNorm));
  if (v >= 0) {
    const r = Math.round(30 + v * 215);
    const g = Math.round(41 + (1 - v) * 30);
    const b = Math.round(59 - v * 25);
    return `rgb(${r},${g},${b})`;
  }
  const a = -v;
  const r = Math.round(30 - a * 18);
  const g = Math.round(41 + a * 145);
  const b = Math.round(59 + a * 185);
  return `rgb(${r},${g},${b})`;
}

function renderThermalSliceSvg(
  res: ThermalConductionResult,
  title: string,
): string {
  const [nx, ny, nz] = res.resolution;
  const zMid = Math.min(nz - 1, Math.floor(nz / 2));
  const W = 320;
  const H = 166;
  const padL = 12;
  const padT = 26;
  const gridW = W - 24;
  const gridH = 112;
  const cellW = gridW / nx;
  const cellH = gridH / ny;
  const spanT = Math.max(1e-4, res.maxTempC - res.minTempC);

  const cells: string[] = [];
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const idx = (zMid * ny + iy) * nx + ix;
      const tNorm = (res.temperaturesC[idx] - res.minTempC) / spanT;
      const x = padL + ix * cellW;
      const y = padT + (ny - 1 - iy) * cellH;
      cells.push(
        `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${(cellW + 0.4).toFixed(1)}" height="${(cellH + 0.4).toFixed(1)}" fill="${heatColor(tNorm)}"/>`,
      );
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="12" y="17" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">${title}</text>`,
    cells.join(''),
    `<rect x="${padL}" y="${padT}" width="${gridW}" height="${gridH}" fill="none" stroke="#334155" stroke-width="1"/>`,
    `<text x="12" y="${H - 8}" fill="#94a3b8" font-family="monospace" font-size="8.5">Min ${res.minTempC.toFixed(1)}°C · Mean ${res.meanTempC.toFixed(1)}°C · Peak ${res.maxTempC.toFixed(1)}°C · ${res.iterations} iters</text>`,
    `</svg>`,
  ].join('');
}

function buildObstacleMask(presetId: LbmPresetId, nx: number, ny: number): Uint8Array {
  const mask = new Uint8Array(nx * ny);
  if (presetId === 'cylinder-wake') {
    const cx = Math.floor(nx * 0.28);
    const cy = Math.floor(ny * 0.5);
    const r = Math.max(2.2, ny * 0.16);
    for (let y = 1; y < ny - 1; y++) {
      for (let x = 1; x < nx - 1; x++) {
        if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= r * r) {
          mask[y * nx + x] = 1;
        }
      }
    }
  } else if (presetId === 'fin-array') {
    for (let x = 11; x <= 26; x++) {
      mask[Math.floor(ny * 0.35) * nx + x] = 1;
      mask[Math.floor(ny * 0.65) * nx + x] = 1;
    }
  } else {
    for (let y = 1; y <= Math.floor(ny * 0.55); y++) {
      mask[y * nx + 14] = 1;
      mask[y * nx + 15] = 1;
    }
    for (let y = Math.floor(ny * 0.45); y < ny - 1; y++) {
      mask[y * nx + 27] = 1;
      mask[y * nx + 28] = 1;
    }
  }
  return mask;
}

function renderLbmFieldSvg(
  res: LbmCfd2DResult,
  mask: Uint8Array,
  field: LbmFieldView,
  title: string,
): string {
  const { nx, ny } = res;
  const W = 320;
  const H = 166;
  const padL = 12;
  const padT = 26;
  const gridW = W - 24;
  const gridH = 112;
  const cellW = gridW / nx;
  const cellH = gridH / ny;

  let maxAbsVort = 1e-5;
  if (field === 'vorticity') {
    for (let i = 0; i < res.vorticity.length; i++) {
      const a = Math.abs(res.vorticity[i]);
      if (a > maxAbsVort) maxAbsVort = a;
    }
  }
  const maxSpd = Math.max(1e-5, res.maxSpeedLU);

  const cells: string[] = [];
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const idx = iy * nx + ix;
      const isWall = iy === 0 || iy === ny - 1 || mask[idx] === 1;
      const fill = isWall
        ? '#1e293b'
        : field === 'vorticity'
          ? vorticityColor(res.vorticity[idx] / maxAbsVort)
          : velocityColor(res.speed[idx] / maxSpd);
      const x = padL + ix * cellW;
      const y = padT + (ny - 1 - iy) * cellH;
      cells.push(
        `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${(cellW + 0.35).toFixed(1)}" height="${(cellH + 0.35).toFixed(1)}" fill="${fill}"/>`,
      );
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="12" y="17" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">${title}</text>`,
    cells.join(''),
    `<rect x="${padL}" y="${padT}" width="${gridW}" height="${gridH}" fill="none" stroke="#334155" stroke-width="1"/>`,
    `<text x="12" y="${H - 8}" fill="#94a3b8" font-family="monospace" font-size="8.5">Re ${res.reynoldsNumber.toFixed(1)} · uMax ${res.maxSpeedLU.toFixed(3)} · Drag ${res.obstacleDragLU.toFixed(4)} · τ=${res.relaxationTau.toFixed(2)}</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateThermal3D(input: Thermal3DInput): Thermal3DEvalResult {
  const preset =
    THERMAL_3D_PRESETS.find((p) => p.id === input.presetId) ??
    THERMAL_3D_PRESETS[0];
  const mat = THERMAL_MATERIALS[input.material];
  const powerW = Math.max(0.2, Math.min(500, input.powerW));
  const convH = Math.max(2, Math.min(2000, input.convH));
  const ambientC = Math.max(-20, Math.min(120, input.ambientC));

  try {
    const result = solveThermalConduction3D({
      boundsMM: preset.boundsMM,
      resolution: THERMAL_GRID_RES,
      material: input.material,
      boundaries: {
        minZ: { kind: 'convection', hWPerM2K: convH * 0.6, ambientTempC: ambientC },
        maxZ: { kind: 'convection', hWPerM2K: convH, ambientTempC: ambientC },
        minX: { kind: 'convection', hWPerM2K: convH * 0.4, ambientTempC: ambientC },
        maxX: { kind: 'convection', hWPerM2K: convH * 0.4, ambientTempC: ambientC },
        minY: { kind: 'insulated' },
        maxY: { kind: 'insulated' },
      },
      heatSources: [
        {
          boundsMM: preset.sourceBoundsMM,
          powerW,
        },
      ],
      mode: 'steady',
      toleranceC: 1e-3,
      maxIterations: 2500,
    });
    const deltaTC = Math.max(0, result.maxTempC - ambientC);
    const thermalResistanceKPerW = powerW > 1e-6 ? deltaTC / powerW : 0;
    const sliceSvg = renderThermalSliceSvg(
      result,
      `3D THERMAL Z-MID · ${mat.id.toUpperCase()} · ${powerW.toFixed(1)}W`,
    );
    return {
      valid: true,
      error: null,
      materialName: mat.name,
      conductivityWPerMK: mat.conductivityWPerMK,
      result,
      deltaTC,
      thermalResistanceKPerW,
      sliceSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      materialName: mat.name,
      conductivityWPerMK: mat.conductivityWPerMK,
      result: null,
      deltaTC: 0,
      thermalResistanceKPerW: 0,
      sliceSvg: '',
    };
  }
}

export function evaluateLbmCfd2D(input: LbmCfdInput): LbmCfdEvalResult {
  const uIn = Math.max(0.01, Math.min(0.15, input.inletVelocityLU));
  const nu = Math.max(0.008, Math.min(0.12, input.viscosityLU));
  const steps = Math.max(40, Math.min(400, Math.round(input.steps)));
  try {
    const mask = buildObstacleMask(input.presetId, LBM_NX, LBM_NY);
    const result = solveLbmCfd2D({
      nx: LBM_NX,
      ny: LBM_NY,
      inletVelocityLU: uIn,
      viscosityLU: nu,
      steps,
      solidMask: mask,
      channelWalls: true,
    });
    const fieldSvg = renderLbmFieldSvg(
      result,
      mask,
      input.field,
      `D2Q9 LBM CFD · ${input.field === 'vorticity' ? 'VORTICITY' : 'VELOCITY |u|'} (${LBM_NX}×${LBM_NY})`,
    );
    const wgsl = buildLbmCollideStreamWgsl(8, 8).replace(/#\d+\s*/g, '');
    return {
      valid: true,
      error: null,
      result,
      fieldSvg,
      wgslChars: wgsl.length,
      wgslSnippet: wgsl.split('\n').slice(0, 10).join('\n'),
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      result: null,
      fieldSvg: '',
      wgslChars: 0,
      wgslSnippet: '',
    };
  }
}
