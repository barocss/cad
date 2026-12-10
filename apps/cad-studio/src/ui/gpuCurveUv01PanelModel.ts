import { buildXYArc } from '@barocss/cad';
import {
  compileNativeSurfaceUV01Material,
  prepareUniformCurvePreview,
  type MeshMaterialDiagnostic,
} from '@barocss/gpu';

export type CurveArcPresetId = 'circle-r24' | 'quarter-arc-r32';

export const CURVE_ARC_PRESETS: readonly {
  readonly id: CurveArcPresetId;
  readonly label: string;
  readonly kind: 'circle' | 'quarter-arc';
  readonly radiusMM: number;
}[] = [
  { id: 'circle-r24', label: 'NURBS Circle R24', kind: 'circle', radiusMM: 24 },
  {
    id: 'quarter-arc-r32',
    label: 'Quarter Arc R32',
    kind: 'quarter-arc',
    radiusMM: 32,
  },
] as const;

export const NATIVE_UV01_PRESETS: readonly {
  readonly id: 'surface-cobalt' | 'surface-copper';
  readonly label: string;
  readonly source: string;
}[] = [
  {
    id: 'surface-cobalt',
    label: 'Native UV01 Cobalt',
    source: `@shader #native_uv01_cobalt {
  @uniform mixK : float(0.0, 1.0, 0.50);
  @let shade : color(mix(#1e3a8a, #38bdf8, clamp(surface_u01 * mixK + surface_v01 * 0.5, 0.0, 1.0)));
  @fragment { color: shade; }
}`,
  },
  {
    id: 'surface-copper',
    label: 'Native UV01 Copper',
    source: `@shader #native_uv01_copper {
  @uniform bias : float(0.0, 1.0, 0.40);
  @let shade : color(mix(#7c2d12, #fb923c, clamp(surface_v01 * bias + surface_u01 * 0.6, 0.0, 1.0)));
  @fragment { color: shade; }
}`,
  },
] as const;

export interface GpuCurveUv01Input {
  readonly arcPresetId: CurveArcPresetId;
  readonly sampleCount: number;
  readonly uv01PresetId: (typeof NATIVE_UV01_PRESETS)[number]['id'];
}

export const GPU_CURVE_UV01_DEFAULTS: Readonly<GpuCurveUv01Input> = {
  arcPresetId: 'circle-r24',
  sampleCount: 33,
  uv01PresetId: 'surface-cobalt',
};

export interface GpuCurveUv01Evaluation {
  readonly valid: boolean;
  readonly error: string | null;
  readonly sampleCount: number;
  readonly curveLengthMM: number;
  readonly profile: string | null;
  readonly uv01Profile: string | null;
  readonly diagnostics: readonly MeshMaterialDiagnostic[];
  readonly curveSvg: string;
}

function renderUniformCurveSvg(
  pointsMM: readonly (readonly [number, number, number])[],
  label: string,
  uv01Profile: string,
): string {
  const W = 330;
  const H = 148;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of pointsMM) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const span = Math.max(10, maxX - minX, maxY - minY);
  const scale = 88 / span;
  const cx = 0.5 * (minX + maxX);
  const cy = 0.5 * (minY + maxY);

  const pts = pointsMM
    .map(
      ([x, y]) =>
        `${(W * 0.5 + (x - cx) * scale).toFixed(1)},${(74 - (y - cy) * scale).toFixed(1)}`,
    )
    .join(' ');
  const dots = pointsMM
    .map(([x, y]) => {
      const sx = W * 0.5 + (x - cx) * scale;
      const sy = 74 - (y - cy) * scale;
      return `<circle cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="1.9" fill="#f59e0b"/>`;
    })
    .join('');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="12" y="15" fill="#f8fafc" font-family="monospace" font-size="9.2" font-weight="bold">UNIFORM CURVE PREVIEW · ${label} (${pointsMM.length} PTS)</text>`,
    `<polyline points="${pts}" fill="none" stroke="#38bdf8" stroke-width="1.8"/>`,
    dots,
    `<text x="12" y="${H - 6}" fill="#cbd5e1" font-family="monospace" font-size="8">UV01: ${uv01Profile}</text>`,
    `</svg>`,
  ].join('');
}

export function evaluateGpuCurveUv01(
  input: GpuCurveUv01Input,
): GpuCurveUv01Evaluation {
  const arcPreset =
    CURVE_ARC_PRESETS.find((a) => a.id === input.arcPresetId) ??
    CURVE_ARC_PRESETS[0];
  const uvPreset =
    NATIVE_UV01_PRESETS.find((u) => u.id === input.uv01PresetId) ??
    NATIVE_UV01_PRESETS[0];
  const count = Math.max(4, Math.min(129, Math.round(input.sampleCount)));

  try {
    const built = buildXYArc(
      arcPreset.kind === 'circle'
        ? {
            kind: 'circle',
            id: 'studio_nurbs_circle',
            center: [0, 0],
            radius: arcPreset.radiusMM,
          }
        : {
            kind: 'quarter-arc',
            id: 'studio_nurbs_arc',
            center: [0, 0],
            radius: arcPreset.radiusMM,
            quadrant: 0,
          },
    );
    const preview = prepareUniformCurvePreview({
      source: built.source,
      count,
    });
    let curveLengthMM = 0;
    for (let i = 1; i < preview.pointsMM.length; i++) {
      const a = preview.pointsMM[i - 1];
      const b = preview.pointsMM[i];
      curveLengthMM += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    }
    const uvCompiled = compileNativeSurfaceUV01Material(uvPreset.source);
    const uv01Profile = uvCompiled.ok ? uvCompiled.material.profile : null;
    const diagnostics = uvCompiled.ok ? [] : uvCompiled.diagnostics;

    return {
      valid: uvCompiled.ok,
      error: uvCompiled.ok ? null : diagnostics[0]?.message ?? 'UV01 compile failed',
      sampleCount: preview.count,
      curveLengthMM,
      profile: preview.profile,
      uv01Profile,
      diagnostics,
      curveSvg: renderUniformCurveSvg(
        preview.pointsMM,
        arcPreset.label,
        uv01Profile ?? 'error',
      ),
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      sampleCount: 0,
      curveLengthMM: 0,
      profile: null,
      uv01Profile: null,
      diagnostics: [],
      curveSvg: '',
    };
  }
}
