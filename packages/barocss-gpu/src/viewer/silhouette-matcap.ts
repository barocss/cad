export type Vec3 = readonly [number, number, number];

export type MatCapInspectionMode = 'clay' | 'ceramic' | 'reflection';

export interface SilhouetteEdgeCandidate {
  readonly id: number;
  readonly p0: Vec3;
  readonly p1: Vec3;
  readonly normalA: Vec3;
  readonly normalB: Vec3;
}

export interface ExtractedSilhouetteSegment {
  readonly edgeId: number;
  readonly p0: Vec3;
  readonly p1: Vec3;
  readonly reason: 'silhouette' | 'crease';
}

export interface SilhouetteExtractOptions {
  /** Treat `view` as camera position (perspective) instead of constant view direction. */
  readonly perspective?: boolean;
  /** Optional crease angle threshold in degrees; edges sharper than this are also emitted. */
  readonly creaseAngleDeg?: number;
  /** Tolerance around zero for `(N1·V)·(N2·V) <= eps`. */
  readonly silhouetteEpsilon?: number;
}

export const MATCAP_MODE_ID: Readonly<Record<MatCapInspectionMode, number>> = {
  clay: 0,
  ceramic: 1,
  reflection: 2,
};

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function normalize3(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!Number.isFinite(len) || len <= 1e-12) {
    throw new Error('Vector must be finite and non-zero');
  }
  return [v[0] / len, v[1] / len, v[2] / len];
}

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}

/**
 * Extracts view-dependent smooth silhouette edges using `(N1·V)·(N2·V) <= 0`
 * (and optional sharp creases) for downstream `lineWGSL` rendering.
 */
export function extractSilhouetteEdges(
  edges: readonly SilhouetteEdgeCandidate[],
  view: Vec3,
  options: SilhouetteExtractOptions = {},
): ExtractedSilhouetteSegment[] {
  const perspective = options.perspective ?? false;
  const eps = options.silhouetteEpsilon ?? 0;
  const creaseCos =
    options.creaseAngleDeg !== undefined
      ? Math.cos((options.creaseAngleDeg * Math.PI) / 180)
      : -2; // disabled by default

  const orthoDir = perspective ? null : normalize3(view);
  const out: ExtractedSilhouetteSegment[] = [];

  for (const edge of edges) {
    const n1 = normalize3(edge.normalA);
    const n2 = normalize3(edge.normalB);

    let vDir: Vec3;
    if (orthoDir) {
      vDir = orthoDir;
    } else {
      const mx = 0.5 * (edge.p0[0] + edge.p1[0]);
      const my = 0.5 * (edge.p0[1] + edge.p1[1]);
      const mz = 0.5 * (edge.p0[2] + edge.p1[2]);
      vDir = normalize3([view[0] - mx, view[1] - my, view[2] - mz]);
    }

    const d1 = dot3(n1, vDir);
    const d2 = dot3(n2, vDir);
    if (d1 * d2 <= eps) {
      out.push({ edgeId: edge.id, p0: edge.p0, p1: edge.p1, reason: 'silhouette' });
    } else if (dot3(n1, n2) < creaseCos) {
      out.push({ edgeId: edge.id, p0: edge.p0, p1: edge.p1, reason: 'crease' });
    }
  }

  return out;
}

/**
 * CPU reference evaluator for industrial MatCap inspection shaders
 * (`clay`, `ceramic`, and high-contrast `reflection`).
 */
export function evaluateMatCapInspection(
  normalView: Vec3,
  mode: MatCapInspectionMode,
): Vec3 {
  const n = normalize3(normalView);
  const key = normalize3([0.45, 0.6, 0.66]);
  const rim = clamp01(1 - Math.abs(n[2]));
  const diff = clamp01(dot3(n, key) * 0.5 + 0.5);

  if (mode === 'clay') {
    const shade = 0.24 + 0.62 * diff + 0.1 * rim ** 2;
    return [clamp01(shade * 0.92), clamp01(shade * 0.87), clamp01(shade * 0.82)];
  }
  if (mode === 'ceramic') {
    const half = normalize3([key[0], key[1], key[2] + 1]);
    const spec = clamp01(dot3(n, half)) ** 48;
    const base = 0.35 + 0.5 * diff;
    return [
      clamp01(base * 0.94 + spec * 0.65),
      clamp01(base * 0.96 + spec * 0.65),
      clamp01(base * 1.0 + spec * 0.65),
    ];
  }
  // High-contrast reflection zebra bands for surface continuity inspection.
  const stripe = Math.sin((n[0] * 6 + n[1] * 14) * Math.PI) * 0.5 + 0.5;
  const band = stripe > 0.5 ? 0.95 : 0.12;
  const tint = band * (0.85 + 0.15 * rim);
  return [clamp01(tint), clamp01(tint), clamp01(tint)];
}

export const SILHOUETTE_EXTRACT_WGSL = /* wgsl */ `
struct EdgeCandidate {
  p0: vec4<f32>,
  p1: vec4<f32>,
  normalA: vec4<f32>,
  normalB: vec4<f32>,
};

struct SilhouetteSegment {
  p0: vec4<f32>,
  p1: vec4<f32>,
};

struct SilhouetteUniforms {
  viewPosOrDir: vec4<f32>, // w = 1.0 perspective, 0.0 orthographic
  epsilon: f32,
  creaseCos: f32,
  pad0: f32,
  pad1: f32,
};

@group(0) @binding(0) var<uniform> params: SilhouetteUniforms;
@group(0) @binding(1) var<storage, read> edges: array<EdgeCandidate>;
@group(0) @binding(2) var<storage, read_write> outCount: atomic<u32>;
@group(0) @binding(3) var<storage, read_write> outSegments: array<SilhouetteSegment>;

@compute @workgroup_size(64, 1, 1)
fn cs_extract_silhouettes(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= arrayLength(&edges)) {
    return;
  }
  let e = edges[idx];
  let n1 = normalize(e.normalA.xyz);
  let n2 = normalize(e.normalB.xyz);
  let mid = 0.5 * (e.p0.xyz + e.p1.xyz);
  let vDir = select(
    normalize(params.viewPosOrDir.xyz),
    normalize(params.viewPosOrDir.xyz - mid),
    params.viewPosOrDir.w > 0.5,
  );
  let d1 = dot(n1, vDir);
  let d2 = dot(n2, vDir);
  if (d1 * d2 <= params.epsilon || dot(n1, n2) < params.creaseCos) {
    let slot = atomicAdd(&outCount, 1u);
    outSegments[slot] = SilhouetteSegment(vec4<f32>(e.p0.xyz, 1.0), vec4<f32>(e.p1.xyz, 1.0));
  }
}
`;

export const MATCAP_INSPECTION_WGSL = /* wgsl */ `
struct MatCapUniforms {
  modeId: u32, // 0=clay, 1=ceramic, 2=reflection
  pad0: u32,
  pad1: u32,
  pad2: u32,
};

@group(0) @binding(0) var<uniform> matcap: MatCapUniforms;

@fragment
fn fs_matcap_inspection(@location(0) viewNormal: vec3<f32>) -> @location(0) vec4<f32> {
  let n = normalize(viewNormal);
  let key = normalize(vec3<f32>(0.45, 0.6, 0.66));
  let rim = clamp(1.0 - abs(n.z), 0.0, 1.0);
  let diff = clamp(dot(n, key) * 0.5 + 0.5, 0.0, 1.0);

  if (matcap.modeId == 1u) {
    let h = normalize(key + vec3<f32>(0.0, 0.0, 1.0));
    let spec = pow(clamp(dot(n, h), 0.0, 1.0), 48.0);
    let base = 0.35 + 0.5 * diff;
    return vec4<f32>(clamp(base * vec3<f32>(0.94, 0.96, 1.0) + vec3<f32>(spec * 0.65), vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
  }
  if (matcap.modeId == 2u) {
    let stripe = sin((n.x * 6.0 + n.y * 14.0) * 3.14159265) * 0.5 + 0.5;
    let band = select(0.12, 0.95, stripe > 0.5);
    let tint = band * (0.85 + 0.15 * rim);
    return vec4<f32>(tint, tint, tint, 1.0);
  }
  let shade = 0.24 + 0.62 * diff + 0.1 * rim * rim;
  return vec4<f32>(clamp(shade * vec3<f32>(0.92, 0.87, 0.82), vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
}
`;
