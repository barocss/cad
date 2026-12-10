import {
  runLbmThermalCfdSimulation,
  type LbmHeatsinkDuctInput,
  type LbmThermalCfdResult,
} from '@barocss/gpu';
import {
  probeGpuCapabilities,
  type GpuCapabilities,
} from '@barocss/gpu/viewer';

export type LbmHeatsinkPresetId =
  | 'server-cpu-fin'
  | 'ev-inverter-coldplate'
  | 'compact-led-driver';

export interface LbmHeatsinkPreset {
  readonly id: LbmHeatsinkPresetId;
  readonly label: string;
  readonly input: Required<
    Pick<
      LbmHeatsinkDuctInput,
      | 'finCount'
      | 'finHeightFraction'
      | 'inletVelocityMPerS'
      | 'heatLoadW'
      | 'ambientTempC'
      | 'ductLengthMM'
      | 'ductHeightMM'
      | 'ductWidthMM'
    >
  >;
}

export const LBM_HEATSINK_PRESETS: readonly LbmHeatsinkPreset[] = [
  {
    id: 'server-cpu-fin',
    label: '1U Server CPU Fin Array (35 W · 2.5 m/s)',
    input: {
      finCount: 6,
      finHeightFraction: 0.52,
      inletVelocityMPerS: 2.5,
      heatLoadW: 35,
      ambientTempC: 25,
      ductLengthMM: 120,
      ductHeightMM: 40,
      ductWidthMM: 60,
    },
  },
  {
    id: 'ev-inverter-coldplate',
    label: 'EV Inverter High-Flux Fin Duct (85 W · 4.8 m/s)',
    input: {
      finCount: 8,
      finHeightFraction: 0.62,
      inletVelocityMPerS: 4.8,
      heatLoadW: 85,
      ambientTempC: 35,
      ductLengthMM: 150,
      ductHeightMM: 45,
      ductWidthMM: 80,
    },
  },
  {
    id: 'compact-led-driver',
    label: 'Compact LED Driver Heatsink (18 W · 1.2 m/s)',
    input: {
      finCount: 5,
      finHeightFraction: 0.48,
      inletVelocityMPerS: 1.2,
      heatLoadW: 18,
      ambientTempC: 28,
      ductLengthMM: 90,
      ductHeightMM: 32,
      ductWidthMM: 45,
    },
  },
];

export const LBM_INTERACTIVE_GRID = {
  nx: 64,
  ny: 32,
  steps: 180,
} as const;

export interface LbmInteractiveEval {
  readonly result: LbmThermalCfdResult;
  readonly thermalStreamlineSvg: string;
}

export function getLbmHeatsinkPreset(id: LbmHeatsinkPresetId): LbmHeatsinkPreset {
  return LBM_HEATSINK_PRESETS.find(p => p.id === id) ?? LBM_HEATSINK_PRESETS[0];
}

function thermalColor(t: number): string {
  const c = Math.max(0, Math.min(1, t));
  const r = Math.round(22 + 230 * Math.min(1, c * 1.45));
  const g = Math.round(45 + 185 * Math.sin(c * Math.PI));
  const b = Math.round(215 * (1 - c));
  return `rgb(${r},${g},${b})`;
}

export function buildLbmThermalStreamlineSvg(res: LbmThermalCfdResult): string {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < res.tempC.length; i++) {
    const v = res.tempC[i];
    if (!Number.isFinite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const span = Math.max(1e-3, hi - lo);
  const cols = Math.min(40, res.nx);
  const rows = Math.min(20, res.ny);
  const x0 = 10;
  const y0 = 18;
  const plotW = 280;
  const plotH = 82;
  const cw = plotW / cols;
  const ch = plotH / rows;

  const cells: string[] = [];
  for (let r = 0; r < rows; r++) {
    // Flip Y so heatsink base is at the bottom
    const gy = Math.min(res.ny - 1, Math.floor(((rows - 1 - r) / rows) * res.ny));
    for (let c = 0; c < cols; c++) {
      const gx = Math.min(res.nx - 1, Math.floor((c / cols) * res.nx));
      const idx = gy * res.nx + gx;
      const isSolid = res.solidMask[idx] === 1;
      const fill = isSolid ? '#94a3b8' : thermalColor((res.tempC[idx] - lo) / span);
      cells.push(
        `<rect x="${(x0 + c * cw).toFixed(1)}" y="${(y0 + r * ch).toFixed(1)}" width="${(cw + 0.4).toFixed(1)}" height="${(ch + 0.4).toFixed(1)}" fill="${fill}" />`,
      );
    }
  }

  const lines: string[] = [];
  for (const sl of res.streamlines.slice(0, 7)) {
    if (sl.points.length < 2) continue;
    const pts = sl.points
      .map(p => `${(x0 + p.xNorm * plotW).toFixed(1)},${(y0 + (1 - p.yNorm) * plotH).toFixed(1)}`)
      .join(' ');
    lines.push(
      `<polyline fill="none" stroke="#e0f2fe" stroke-opacity="0.72" stroke-width="1" points="${pts}" />`,
    );
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 116" width="300" height="116">
  <rect x="0" y="0" width="300" height="116" rx="4" fill="#14171c" />
  <text x="10" y="13" fill="#cbd5e1" font-family="ui-monospace, monospace" font-size="8.8">LBM Thermal-CFD &amp; RK4 Streamlines · Tj ${res.junctionTempC.toFixed(1)} °C</text>
  ${cells.join('')}
  ${lines.join('')}
  <text x="10" y="111" fill="#94a3b8" font-family="ui-monospace, monospace" font-size="8">${lo.toFixed(1)} °C</text>
  <text x="150" y="111" text-anchor="middle" fill="#94a3b8" font-family="ui-monospace, monospace" font-size="8">ΔP ${res.pressureDropPa.toFixed(1)} Pa · Max ${res.maxSpeedMPerS.toFixed(2)} m/s</text>
  <text x="290" y="111" text-anchor="end" fill="#94a3b8" font-family="ui-monospace, monospace" font-size="8">${hi.toFixed(1)} °C</text>
</svg>`;
}

export function evaluateInteractiveLbmPanel(
  input: LbmHeatsinkDuctInput,
): LbmInteractiveEval {
  const result = runLbmThermalCfdSimulation({
    ...LBM_INTERACTIVE_GRID,
    ...input,
  });
  return {
    result,
    thermalStreamlineSvg: buildLbmThermalStreamlineSvg(result),
  };
}

export async function probeRuntimeGpuHardware(): Promise<GpuCapabilities> {
  return probeGpuCapabilities({ powerPreference: 'high-performance' });
}
