import {
  compileEngineUVMaterial,
  lowerEngineUVMaterial,
  prepareClothLayer,
  type ClothLayerV0,
  type MeshMaterialDiagnostic,
} from '@barocss/gpu';

export type ClothUvPresetId = 'uv-cobalt-weave' | 'uv-carbon-diag' | 'uv-thermal-stripe';

export const CLOTH_UV_PRESETS: readonly {
  readonly id: ClothUvPresetId;
  readonly label: string;
  readonly source: string;
}[] = [
  {
    id: 'uv-cobalt-weave',
    label: 'Cobalt UV Gradient Weave',
    source: `@shader #cloth_cobalt_uv {
  @uniform gain : float(0.0, 1.0, 0.55);
  @let grad : color(mix(#1e3a8a, #38bdf8, clamp(uv_u * gain + uv_v * (1.0 - gain), 0.0, 1.0)));
  @fragment { color: grad; }
}`,
  },
  {
    id: 'uv-carbon-diag',
    label: 'Diagonal Carbon Tow Blend',
    source: `@shader #cloth_carbon_uv {
  @uniform sheen : float(0.0, 1.0, 0.40);
  @let tow : color(mix(#0f172a, #94a3b8, clamp((uv_u + uv_v) * 0.5 * sheen + 0.2, 0.0, 1.0)));
  @fragment { color: tow; }
}`,
  },
  {
    id: 'uv-thermal-stripe',
    label: 'Amber-Cyan Strain Band',
    source: `@shader #cloth_strain_uv {
  @uniform bias : float(0.0, 1.0, 0.50);
  @let band : color(mix(#f59e0b, #22d3ee, clamp(uv_v * bias + uv_u * 0.5, 0.0, 1.0)));
  @fragment { color: band; }
}`,
  },
] as const;

export interface GpuClothUvInput {
  readonly presetId: ClothUvPresetId;
  readonly stepIndex: number;
  readonly waveAmplitude: number;
  readonly sagDepth: number;
}

export const GPU_CLOTH_UV_DEFAULTS: Readonly<GpuClothUvInput> = {
  presetId: 'uv-cobalt-weave',
  stepIndex: 24,
  waveAmplitude: 0.14,
  sagDepth: 0.22,
};

export interface GpuClothUvEvaluation {
  readonly valid: boolean;
  readonly error: string | null;
  readonly vertexCount: number;
  readonly triangleCount: number;
  readonly normalMeanY: number;
  readonly uvProfile: string | null;
  readonly uvExpr: string;
  readonly diagnostics: readonly MeshMaterialDiagnostic[];
  readonly clothSvg: string;
}

const CANONICAL_CLOTH_INDICES: readonly number[] = (() => {
  const idx: number[] = [];
  for (let z = 0; z < 16; z++) {
    for (let x = 0; x < 16; x++) {
      const a = z * 17 + x;
      idx.push(a, a + 17, a + 1, a + 1, a + 17, a + 18);
    }
  }
  return idx;
})();

function buildClothLayerDto(input: GpuClothUvInput): ClothLayerV0 {
  const step = Math.max(0, Math.min(240, Math.round(input.stepIndex)));
  const amp = Math.max(0, Math.min(0.6, input.waveAmplitude));
  const sag = Math.max(0, Math.min(0.8, input.sagDepth));
  const phase = step * 0.18;
  const positions: number[] = [];

  for (let gz = 0; gz < 17; gz++) {
    const v = gz / 16;
    const z = (v - 0.5) * 2.0;
    for (let gx = 0; gx < 17; gx++) {
      const u = gx / 16;
      const x = (u - 0.5) * 2.0;
      const sagTerm = -sag * Math.sin(u * Math.PI) * Math.sin(v * Math.PI);
      const waveTerm = amp * Math.sin(u * Math.PI * 2.0 + phase) * v;
      const y = 1.0 + sagTerm + waveTerm;
      positions.push(x, y, z);
    }
  }

  return {
    version: 0,
    kind: 'simulation-cloth',
    layerId: 'studio_cloth_main',
    contextId: 'gpu_showcase_ctx',
    sceneRevision: 'rev_1',
    stepIndex: step,
    coordinateSystem: 'right-handed-y-up-scene-units',
    positions,
    indices: [...CANONICAL_CLOTH_INDICES],
  };
}

function renderClothSvg(
  positions: Float32Array,
  step: number,
  meanNy: number,
  profile: string,
): string {
  const W = 330;
  const H = 148;
  const proj = (x: number, y: number, z: number): [number, number] => [
    W * 0.5 + (x - z * 0.65) * 78,
    118 + (x * 0.25 + z * 0.35) * 34 - y * 46,
  ];

  const lines: string[] = [];
  // Draw every 2nd grid line for crisp 17x17 draped cloth visualization
  for (let gz = 0; gz < 17; gz += 2) {
    const pts: string[] = [];
    for (let gx = 0; gx < 17; gx++) {
      const o = (gz * 17 + gx) * 3;
      const [sx, sy] = proj(positions[o], positions[o + 1], positions[o + 2]);
      pts.push(`${sx.toFixed(1)},${sy.toFixed(1)}`);
    }
    lines.push(
      `<polyline points="${pts.join(' ')}" fill="none" stroke="#38bdf8" stroke-width="1.1" opacity="0.85"/>`,
    );
  }
  for (let gx = 0; gx < 17; gx += 2) {
    const pts: string[] = [];
    for (let gz = 0; gz < 17; gz++) {
      const o = (gz * 17 + gx) * 3;
      const [sx, sy] = proj(positions[o], positions[o + 1], positions[o + 2]);
      pts.push(`${sx.toFixed(1)},${sy.toFixed(1)}`);
    }
    lines.push(
      `<polyline points="${pts.join(' ')}" fill="none" stroke="#60a5fa" stroke-width="0.9" opacity="0.65"/>`,
    );
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="12" y="15" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">GPU CLOTH LAYER (17×17) · STEP ${step}</text>`,
    lines.join(''),
    `<text x="12" y="${H - 6}" fill="#cbd5e1" font-family="monospace" font-size="8">289v · 512t · Mean Ny=${meanNy.toFixed(3)} · ${profile}</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateGpuClothUv(
  input: GpuClothUvInput,
): GpuClothUvEvaluation {
  const preset =
    CLOTH_UV_PRESETS.find((p) => p.id === input.presetId) ??
    CLOTH_UV_PRESETS[0];

  try {
    const dto = buildClothLayerDto(input);
    const prepared = prepareClothLayer(dto, null, true);
    if (!prepared) {
      return {
        valid: false,
        error: 'Cloth layer returned null.',
        vertexCount: 0,
        triangleCount: 0,
        normalMeanY: 0,
        uvProfile: null,
        uvExpr: '',
        diagnostics: [],
        clothSvg: '',
      };
    }

    let sumNy = 0;
    const vCount = prepared.positions.length / 3;
    for (let i = 0; i < vCount; i++) {
      sumNy += prepared.normals[i * 3 + 1];
    }
    const normalMeanY = sumNy / Math.max(1, vCount);

    const compiled = compileEngineUVMaterial(preset.source);
    let uvExpr = '';
    let uvProfile: string | null = null;
    let diagnostics: readonly MeshMaterialDiagnostic[] = [];

    if (compiled.ok) {
      uvProfile = compiled.material.profile;
      const lowered = lowerEngineUVMaterial(compiled.material);
      uvExpr = lowered.expression;
    } else {
      diagnostics = compiled.diagnostics;
    }

    const clothSvg = renderClothSvg(
      prepared.positions,
      dto.stepIndex,
      normalMeanY,
      uvProfile ?? 'uv-error',
    );

    return {
      valid: compiled.ok,
      error: compiled.ok ? null : diagnostics[0]?.message ?? 'UV compile failed',
      vertexCount: vCount,
      triangleCount: prepared.indices.length / 3,
      normalMeanY,
      uvProfile,
      uvExpr,
      diagnostics,
      clothSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      vertexCount: 0,
      triangleCount: 0,
      normalMeanY: 0,
      uvProfile: null,
      uvExpr: '',
      diagnostics: [],
      clothSvg: '',
    };
  }
}
