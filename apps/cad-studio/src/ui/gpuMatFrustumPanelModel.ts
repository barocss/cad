import {
  compileMeshMaterial,
  lowerMeshMaterialWGSL,
  prepareEngineSceneFrustum,
  type EngineSceneFrustumEntryV0,
  type MeshMaterialDiagnostic,
} from '@barocss/gpu';

export type GpuMatFrustumMode = 'material-dsl' | 'frustum-cull' | 'curve-uv01' | 'stage-map';
export type MaterialDslPresetId = 'cobalt-anodized' | 'brushed-alloy' | 'error-demo';

export const MATERIAL_DSL_PRESETS: readonly {
  readonly id: MaterialDslPresetId;
  readonly label: string;
  readonly source: string;
}[] = [
  {
    id: 'cobalt-anodized',
    label: 'Anodized Cobalt Blend',
    source: `@shader #cobalt_anodized {
  @uniform blend : float(0.0, 1.0, 0.45);
  @let warm : color(mix(#1e3a8a, #38bdf8, blend));
  @fragment { color: warm; }
}`,
  },
  {
    id: 'brushed-alloy',
    label: 'Machined Titanium Sheen',
    source: `@shader #ti_sheen {
  @uniform sheen : float(0.0, 1.0, 0.35);
  @let tint : color(mix(#64748b, #e2e8f0, clamp(sheen, 0.0, 1.0)));
  @fragment { color: tint; }
}`,
  },
  {
    id: 'error-demo',
    label: 'Diagnostic Test (Invalid Range)',
    source: `@shader #bad_range {
  @uniform k : float(1.0, 0.0, 0.5);
  @fragment { color: #38bdf8; }
}`,
  },
];

export interface MaterialCompileEvalResult {
  readonly ok: boolean;
  readonly shaderId: string | null;
  readonly uniformCount: number;
  readonly wgslExpression: string;
  readonly diagnostics: readonly MeshMaterialDiagnostic[];
}

export interface FrustumCullInput {
  readonly gridSpan: number;
  readonly fovDeg: number;
  readonly cameraDist: number;
  readonly yawDeg: number;
}

export const FRUSTUM_CULL_DEFAULTS: FrustumCullInput = {
  gridSpan: 5,
  fovDeg: 45,
  cameraDist: 10,
  yawDeg: 0,
};

export interface FrustumCullEvalResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly totalNodes: number;
  readonly insideCount: number;
  readonly intersectingCount: number;
  readonly outsideCount: number;
  readonly cullSavingsPct: number;
  readonly entries: readonly EngineSceneFrustumEntryV0[];
  readonly frustumSvg: string;
}

const UNIT_BOX_POSITIONS: readonly number[] = [
  -0.4, -0.4, 0.4, 0.4, -0.4, 0.4, 0.4, 0.4, 0.4, -0.4, 0.4, 0.4,
  -0.4, -0.4, -0.4, -0.4, 0.4, -0.4, 0.4, 0.4, -0.4, 0.4, -0.4, -0.4,
];

const UNIT_BOX_NORMALS: readonly number[] = [
  0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
  0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1,
];

const UNIT_BOX_UVS: readonly number[] = [
  0, 0, 1, 0, 1, 1, 0, 1,
  0, 0, 1, 0, 1, 1, 0, 1,
];

const UNIT_BOX_INDICES: readonly number[] = [
  0, 1, 2, 0, 2, 3,
  4, 5, 6, 4, 6, 7,
];

export function evaluateMaterialDsl(source: string): MaterialCompileEvalResult {
  const res = compileMeshMaterial(source);
  if (!res.ok) {
    return {
      ok: false,
      shaderId: null,
      uniformCount: 0,
      wgslExpression: '',
      diagnostics: res.diagnostics,
    };
  }
  const lowered = lowerMeshMaterialWGSL(res.material);
  return {
    ok: true,
    shaderId: res.material.shaderId,
    uniformCount: res.material.uniforms.length,
    wgslExpression: lowered.expression,
    diagnostics: [],
  };
}

export function evaluateFrustumCulling(
  input: FrustumCullInput,
): FrustumCullEvalResult {
  const n = Math.max(3, Math.min(7, Math.round(input.gridSpan)));
  const fovY = Math.max(20, Math.min(95, input.fovDeg));
  const dist = Math.max(4, Math.min(28, input.cameraDist));
  const yawRad = ((input.yawDeg % 360) * Math.PI) / 180;

  try {
    const half = (n - 1) * 0.5;
    const spacing = 3.2;
    const nodes: {
      id: string;
      type: 'mesh';
      parentId: null;
      translation: [number, number, number];
      rotationXYZW: [number, number, number, number];
      scale: [number, number, number];
      visible: boolean;
      geometryId: string;
      materialId: string;
    }[] = [];

    const coords: [number, number][] = [];
    for (let iz = 0; iz < n; iz++) {
      for (let ix = 0; ix < n; ix++) {
        const x = (ix - half) * spacing;
        const z = (iz - half) * spacing;
        coords.push([x, z]);
        nodes.push({
          id: `part_${ix}_${iz}`,
          type: 'mesh',
          parentId: null,
          translation: [x, 0, z],
          rotationXYZW: [0, 0, 0, 1],
          scale: [1, 1, 1],
          visible: true,
          geometryId: 'geo_box',
          materialId: 'mat_cobalt',
        });
      }
    }

    const eye: [number, number, number] = [
      Math.sin(yawRad) * dist,
      2.2,
      Math.cos(yawRad) * dist,
    ];

    const scene = {
      format: 'barocss-gpu-engine-scene' as const,
      version: 0 as const,
      id: 'studio_frustum_probe',
      coordinateSystem: 'right-handed-y-up' as const,
      positionUnit: 'scene' as const,
      background: [0.06, 0.09, 0.16] as [number, number, number],
      camera: {
        eye,
        target: [0, 0, 0] as [number, number, number],
        up: [0, 1, 0] as [number, number, number],
        fovY,
        near: 1.0,
        far: 18.0,
      },
      geometries: [
        {
          format: 'barocss-gpu-triangle-geometry' as const,
          version: 0 as const,
          id: 'geo_box',
          coordinateSystem: 'right-handed-y-up' as const,
          positionUnit: 'scene' as const,
          winding: 'ccw' as const,
          positions: [...UNIT_BOX_POSITIONS],
          normals: [...UNIT_BOX_NORMALS],
          uvs: [...UNIT_BOX_UVS],
          indices: [...UNIT_BOX_INDICES],
        },
      ],
      materials: [
        {
          id: 'mat_cobalt',
          type: 'unlit' as const,
          colorSpace: 'linear' as const,
          color: [0.22, 0.74, 0.97] as [number, number, number],
        },
      ],
      nodes,
    };

    const frustum = prepareEngineSceneFrustum(scene, {
      format: 'barocss-gpu-engine-scene-frustum-request',
      version: 0,
      viewportWidth: 1280,
      viewportHeight: 720,
    });

    let insideCount = 0;
    let intersectingCount = 0;
    let outsideCount = 0;
    for (const e of frustum.entries) {
      if (e.classification === 'inside') insideCount++;
      else if (e.classification === 'intersecting') intersectingCount++;
      else outsideCount++;
    }

    const totalNodes = frustum.entries.length;
    const cullSavingsPct =
      totalNodes > 0 ? (outsideCount / totalNodes) * 100 : 0;

    // Render top-down XZ frustum visibility map
    const W = 320;
    const H = 156;
    const worldR = Math.max(dist + 3, half * spacing + 4);
    const scale = 54 / worldR;
    const cx = W * 0.5;
    const cy = 82;
    const mx = (x: number) => cx + x * scale;
    const mz = (z: number) => cy + z * scale;

    const boxes = frustum.entries
      .map((e, idx) => {
        const [x, z] = coords[idx];
        const fill =
          e.classification === 'inside'
            ? '#22c55e'
            : e.classification === 'intersecting'
              ? '#f59e0b'
              : '#475569';
        return `<rect x="${(mx(x) - 3.5).toFixed(1)}" y="${(mz(z) - 3.5).toFixed(1)}" width="7" height="7" rx="1" fill="${fill}" opacity="${e.classification === 'outside' ? '0.45' : '0.92'}"/>`;
      })
      .join('');

    const camSvg = `<line x1="${mx(eye[0]).toFixed(1)}" y1="${mz(eye[2]).toFixed(1)}" x2="${cx.toFixed(1)}" y2="${cy.toFixed(1)}" stroke="#38bdf8" stroke-width="1.2" stroke-dasharray="3,2"/><circle cx="${mx(eye[0]).toFixed(1)}" cy="${mz(eye[2]).toFixed(1)}" r="4" fill="#38bdf8"/>`;

    const frustumSvg = [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
      `<rect width="100%" height="100%" fill="#0f172a"/>`,
      `<text x="12" y="16" fill="#f8fafc" font-family="monospace" font-size="9.5" font-weight="bold">FRUSTUM CULL XZ · ${frustum.candidateNodeIds.length}/${totalNodes} VISIBLE (−${cullSavingsPct.toFixed(0)}%)</text>`,
      boxes,
      camSvg,
      `<text x="12" y="${H - 7}" fill="#94a3b8" font-family="monospace" font-size="8.5">Green: Inside (${insideCount}) · Amber: Edge (${intersectingCount}) · Slate: Culled (${outsideCount})</text>`,
      `</svg>`,
    ].join('');

    return {
      valid: true,
      error: null,
      totalNodes,
      insideCount,
      intersectingCount,
      outsideCount,
      cullSavingsPct,
      entries: frustum.entries,
      frustumSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      totalNodes: 0,
      insideCount: 0,
      intersectingCount: 0,
      outsideCount: 0,
      cullSavingsPct: 0,
      entries: [],
      frustumSvg: '',
    };
  }
}
