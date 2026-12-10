import {
  buildScalarVertexColors,
  createEngineeringStage,
  ENGINEERING_MATERIALS,
  sampleEngineeringColormap,
  STUDIO_LIGHTING_PRESETS,
  type EngineeringMaterialId,
  type EngineeringStageStats,
  type ScalarColormapId,
  type StudioLightingPresetId,
} from '@barocss/gpu/api';

export const GPU_STAGE_MATERIAL_OPTIONS: readonly {
  readonly value: EngineeringMaterialId;
  readonly label: string;
}[] = [
  { value: 'aluminum-6061', label: 'Al 6061-T6' },
  { value: 'stainless-304', label: 'SS 304' },
  { value: 'titanium-ti6al4v', label: 'Ti-6Al-4V' },
  { value: 'anodized-black', label: 'Anodized Blk' },
  { value: 'brass-c360', label: 'Brass C360' },
  { value: 'copper-c110', label: 'Copper C110' },
  { value: 'carbon-weave', label: 'Carbon Weave' },
  { value: 'polycarbonate-clear', label: 'Clear PC' },
];

export const GPU_STAGE_LIGHTING_OPTIONS: readonly {
  readonly value: StudioLightingPresetId;
  readonly label: string;
}[] = [
  { value: 'studio-3point', label: 'Studio 3-Pt' },
  { value: 'technical-high-key', label: 'Tech High-Key' },
  { value: 'dark-showcase', label: 'Dark Showcase' },
  { value: 'inspection-flat', label: 'Inspect Flat' },
];

export const GPU_STAGE_COLORMAP_OPTIONS: readonly {
  readonly value: ScalarColormapId;
  readonly label: string;
}[] = [
  { value: 'turbo', label: 'Turbo (FEA)' },
  { value: 'viridis', label: 'Viridis' },
  { value: 'coolwarm', label: 'Cool-Warm' },
];

export interface GpuStageColormapInput {
  readonly materialId: EngineeringMaterialId;
  readonly lightingId: StudioLightingPresetId;
  readonly colormapId: ScalarColormapId;
  readonly instanceCount: number;
  readonly sectionOffsetMM: number;
}

export const GPU_STAGE_COLORMAP_DEFAULTS: GpuStageColormapInput = {
  materialId: 'aluminum-6061',
  lightingId: 'studio-3point',
  colormapId: 'turbo',
  instanceCount: 64,
  sectionOffsetMM: 0,
};

export interface GpuStageColormapSummary {
  readonly valid: boolean;
  readonly error?: string;
  readonly materialHex: string;
  readonly metallic: number;
  readonly roughness: number;
  readonly lightCount: number;
  readonly vertexColorBytes: number;
  readonly stats: EngineeringStageStats | null;
  readonly previewSvg: string;
}

const SAMPLE_UNIT_BOX_POSITIONS = new Float32Array([
  -10, -10, -10, 10, -10, -10, 10, 10, -10, -10, 10, -10,
  -10, -10, 10, 10, -10, 10, 10, 10, 10, -10, 10, 10,
]);
const SAMPLE_UNIT_BOX_INDICES = new Uint32Array([
  0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7,
  0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6,
  1, 2, 6, 1, 6, 5, 3, 0, 4, 3, 4, 7,
]);
const SAMPLE_SCALARS = new Float32Array([0, 12, 28, 45, 62, 78, 91, 100]);

function rgb01ToHex(rgb: readonly [number, number, number]): string {
  const ch = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v * 255)))
      .toString(16)
      .padStart(2, '0');
  return `#${ch(rgb[0])}${ch(rgb[1])}${ch(rgb[2])}`;
}

function buildStageColormapSvg(
  matId: EngineeringMaterialId,
  matColor: string,
  metallic: number,
  roughness: number,
  colormapId: ScalarColormapId,
  lightingId: StudioLightingPresetId,
  lightCount: number,
): string {
  const W = 280;
  const H = 118;
  const stops = 24;
  const barW = 256 / stops;
  const rampEls = Array.from({ length: stops }, (_, i) => {
    const t = i / (stops - 1);
    const hex = rgb01ToHex(sampleEngineeringColormap(t, colormapId));
    return `<rect x="${(12 + i * barW).toFixed(1)}" y="66" width="${(barW + 0.5).toFixed(1)}" height="16" fill="${hex}"/>`;
  }).join('');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect width="${W}" height="${H}" fill="#0f172a" rx="6"/>`,
    `<text x="12" y="15" fill="#e2e8f0" font-family="monospace" font-size="8.2" font-weight="700">GPU STAGE PBR &amp; SCALAR RAMP</text>`,
    `<rect x="12" y="23" width="32" height="28" rx="4" fill="${matColor}" stroke="#475569" stroke-width="1"/>`,
    `<text x="52" y="34" fill="#e2e8f0" font-family="monospace" font-size="8" font-weight="700">${matId}</text>`,
    `<text x="52" y="46" fill="#94a3b8" font-family="monospace" font-size="7.4">Metal ${metallic.toFixed(2)} · Rough ${roughness.toFixed(2)} · ${lightCount} lights (${lightingId})</text>`,
    `<text x="12" y="61" fill="#cbd5e1" font-family="monospace" font-size="7.3">COLORMAP: ${colormapId.toUpperCase()} (0.0 → 1.0)</text>`,
    rampEls,
    `<text x="12" y="96" fill="#94a3b8" font-family="monospace" font-size="7.2">0.0 (Min)</text>`,
    `<text x="128" y="96" fill="#cbd5e1" font-family="monospace" font-size="7.2">0.5</text>`,
    `<text x="226" y="96" fill="#94a3b8" font-family="monospace" font-size="7.2">1.0 (Max)</text>`,
    `<text x="12" y="110" fill="#38bdf8" font-family="monospace" font-size="7.2">EngineeringStage API · Float32 RGB Vertex Overlay</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateGpuStageColormapPanel(
  input: GpuStageColormapInput,
): GpuStageColormapSummary {
  try {
    const mat = ENGINEERING_MATERIALS[input.materialId];
    const lighting = STUDIO_LIGHTING_PRESETS[input.lightingId];
    const instances = Math.max(1, Math.min(4096, Math.round(input.instanceCount)));

    const vColors = buildScalarVertexColors(SAMPLE_SCALARS, {
      colormap: input.colormapId,
      min: 0,
      max: 100,
    });

    const stage = createEngineeringStage({
      lightingPreset: input.lightingId,
      view: 'iso',
      projection: 'perspective',
    });
    stage.addPart(
      'bracket-assembly',
      {
        positions: SAMPLE_UNIT_BOX_POSITIONS,
        indices: SAMPLE_UNIT_BOX_INDICES,
      },
      {
        material: input.materialId,
        showEdges: true,
        instanceCount: instances,
      },
    );
    if (Math.abs(input.sectionOffsetMM) > 0.01) {
      stage.setSectionPlane({
        axis: 'z',
        offset: input.sectionOffsetMM,
      });
    }
    const stats = stage.getStats();
    const matColor = typeof mat.color === 'string' ? mat.color : '#cfd6de';
    const metallic = mat.metallic ?? 0;
    const roughness = mat.roughness ?? 0.5;
    const previewSvg = buildStageColormapSvg(
      input.materialId,
      matColor,
      metallic,
      roughness,
      input.colormapId,
      input.lightingId,
      lighting.lights.length,
    );

    return {
      valid: true,
      materialHex: matColor,
      metallic,
      roughness,
      lightCount: lighting.lights.length,
      vertexColorBytes: vColors.byteLength,
      stats,
      previewSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      materialHex: '#cfd6de',
      metallic: 0,
      roughness: 0.5,
      lightCount: 0,
      vertexColorBytes: 0,
      stats: null,
      previewSvg: '',
    };
  }
}
