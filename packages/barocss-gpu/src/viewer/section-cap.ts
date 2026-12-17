export type Vec3 = readonly [number, number, number];
export type Vec4 = readonly [number, number, number, number];

export type Iso128HatchPattern =
  | 'ansi31'
  | 'ansi32'
  | 'cross'
  | 'aluminum'
  | 'brass'
  | 'polymer';

export interface SectionPlane {
  readonly normal: Vec3;
  readonly distance: number;
}

export interface SectionCapMaterial {
  readonly bodyId: string;
  readonly color: Vec4;
  readonly hatch: Iso128HatchPattern;
  readonly spacingPx?: number;
  readonly angleDeg?: number;
}

export interface SectionCapQuad {
  readonly center: Vec3;
  readonly tangentU: Vec3;
  readonly tangentV: Vec3;
  readonly normal: Vec3;
  readonly corners: readonly [Vec3, Vec3, Vec3, Vec3];
}

export interface StencilFaceOp {
  readonly compare: 'always' | 'not-equal';
  readonly failOp: 'keep';
  readonly depthFailOp: 'keep' | 'increment-wrap' | 'decrement-wrap';
  readonly passOp: 'keep' | 'increment-wrap' | 'decrement-wrap' | 'zero';
}

export interface SectionCapStencilPipelineState {
  readonly volumeBackFace: StencilFaceOp;
  readonly volumeFrontFace: StencilFaceOp;
  readonly capFill: StencilFaceOp;
  readonly capDepthWriteEnabled: boolean;
  readonly capCullMode: 'none';
}

export const HATCH_PATTERN_ID: Readonly<Record<Iso128HatchPattern, number>> = {
  ansi31: 0,
  ansi32: 1,
  cross: 2,
  aluminum: 3,
  brass: 4,
  polymer: 5,
};

const HATCH_DEFAULT_ANGLE_DEG: Readonly<Record<Iso128HatchPattern, number>> = {
  ansi31: 45,
  ansi32: 45,
  cross: 45,
  aluminum: -45,
  brass: 45,
  polymer: 30,
};

export const SECTION_CAP_UNIFORM_FLOATS = 24;

function normalizeVec3(v: Vec3, label: string): Vec3 {
  if (!Number.isFinite(v[0]) || !Number.isFinite(v[1]) || !Number.isFinite(v[2])) {
    throw new Error(`${label} must contain finite numbers`);
  }
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len <= 1e-9) {
    throw new Error(`${label} must be non-zero`);
  }
  return [v[0] / len, v[1] / len, v[2] / len];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function normalizeSectionPlanes(
  planes: readonly SectionPlane[],
): SectionPlane[] {
  if (planes.length < 1 || planes.length > 3) {
    throw new Error(`Section cap supports 1 to 3 planes, received ${planes.length}`);
  }
  return planes.map((plane, idx) => {
    if (!Number.isFinite(plane.distance)) {
      throw new Error(`plane[${idx}].distance must be finite`);
    }
    return {
      normal: normalizeVec3(plane.normal, `plane[${idx}].normal`),
      distance: plane.distance,
    };
  });
}

export function buildSectionCapUniformBuffer(
  planes: readonly SectionPlane[],
  material: SectionCapMaterial,
): Float32Array {
  const normalized = normalizeSectionPlanes(planes);
  const spacingPx = material.spacingPx ?? 8;
  if (!Number.isFinite(spacingPx) || spacingPx <= 0) {
    throw new Error('material.spacingPx must be a positive finite number');
  }
  const angleDeg = material.angleDeg ?? HATCH_DEFAULT_ANGLE_DEG[material.hatch];
  if (!Number.isFinite(angleDeg)) {
    throw new Error('material.angleDeg must be finite');
  }

  // Layout (24 floats = 96 bytes, 16-byte aligned):
  // [0..11]  plane0..plane2 (nx, ny, nz, distance)
  // [12..15] capColor (r, g, b, a)
  // [16..19] params (planeCount, hatchId, spacingPx, angleRad)
  // [20..23] reserved padding
  const buf = new Float32Array(SECTION_CAP_UNIFORM_FLOATS);
  for (let i = 0; i < normalized.length; i++) {
    const p = normalized[i];
    buf[i * 4 + 0] = p.normal[0];
    buf[i * 4 + 1] = p.normal[1];
    buf[i * 4 + 2] = p.normal[2];
    buf[i * 4 + 3] = p.distance;
  }
  buf[12] = material.color[0];
  buf[13] = material.color[1];
  buf[14] = material.color[2];
  buf[15] = material.color[3];
  buf[16] = normalized.length;
  buf[17] = HATCH_PATTERN_ID[material.hatch];
  buf[18] = spacingPx;
  buf[19] = (angleDeg * Math.PI) / 180;
  return buf;
}

export function buildSectionCapStencilState(): SectionCapStencilPipelineState {
  return {
    volumeBackFace: {
      compare: 'always',
      failOp: 'keep',
      depthFailOp: 'keep',
      passOp: 'increment-wrap',
    },
    volumeFrontFace: {
      compare: 'always',
      failOp: 'keep',
      depthFailOp: 'keep',
      passOp: 'decrement-wrap',
    },
    capFill: {
      compare: 'not-equal',
      failOp: 'keep',
      depthFailOp: 'keep',
      passOp: 'zero',
    },
    capDepthWriteEnabled: true,
    capCullMode: 'none',
  };
}

export function computeCapQuadBasis(
  plane: SectionPlane,
  halfExtent: number,
): SectionCapQuad {
  if (!Number.isFinite(halfExtent) || halfExtent <= 0) {
    throw new Error('halfExtent must be a positive finite number');
  }
  if (!Number.isFinite(plane.distance)) {
    throw new Error('plane.distance must be finite');
  }
  const n = normalizeVec3(plane.normal, 'plane.normal');
  const up: Vec3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
  const tangentU = normalizeVec3(cross(up, n), 'tangentU');
  const tangentV = cross(n, tangentU);
  const center: Vec3 = [
    n[0] * plane.distance,
    n[1] * plane.distance,
    n[2] * plane.distance,
  ];
  const makeCorner = (su: number, sv: number): Vec3 => [
    center[0] + tangentU[0] * su * halfExtent + tangentV[0] * sv * halfExtent,
    center[1] + tangentU[1] * su * halfExtent + tangentV[1] * sv * halfExtent,
    center[2] + tangentU[2] * su * halfExtent + tangentV[2] * sv * halfExtent,
  ];
  return {
    center,
    tangentU,
    tangentV,
    normal: n,
    corners: [
      makeCorner(-1, -1),
      makeCorner(1, -1),
      makeCorner(1, 1),
      makeCorner(-1, 1),
    ],
  };
}

export const SECTION_CAP_WGSL = /* wgsl */ `
struct SectionCapUniforms {
  planes: array<vec4<f32>, 3>,
  capColor: vec4<f32>,
  params: vec4<f32>, // x=planeCount, y=hatchId, z=spacingPx, w=angleRad
};

@group(0) @binding(0) var<uniform> capUniforms: SectionCapUniforms;

fn iso128LineMask(coord: f32, spacing: f32, width: f32) -> f32 {
  let m = abs(fract(coord / spacing + 0.5) - 0.5) * spacing;
  return 1.0 - smoothstep(width * 0.5, width, m);
}

fn evalIso128Hatch(fragCoord: vec2<f32>, hatchId: i32, spacing: f32, angleRad: f32) -> f32 {
  let c = cos(angleRad);
  let s = sin(angleRad);
  let u = fragCoord.x * c + fragCoord.y * s;
  let v = -fragCoord.x * s + fragCoord.y * c;
  let lineW = 1.2;

  if (hatchId == 1) {
    // ansi32: double-line steel hatch
    return max(iso128LineMask(u, spacing, lineW), iso128LineMask(u + spacing * 0.28, spacing, lineW));
  }
  if (hatchId == 2) {
    // cross: orthogonal grid
    return max(iso128LineMask(u, spacing, lineW), iso128LineMask(v, spacing, lineW));
  }
  if (hatchId == 3) {
    // aluminum: alternating solid/spaced pair
    return max(iso128LineMask(u, spacing, lineW), iso128LineMask(u, spacing * 2.0, lineW * 1.4));
  }
  if (hatchId == 4) {
    // brass: continuous + dashed secondary line
    let primary = iso128LineMask(u, spacing, lineW);
    let dash = step(0.45, fract(v / (spacing * 1.5)));
    let secondary = iso128LineMask(u + spacing * 0.5, spacing, lineW) * dash;
    return max(primary, secondary);
  }
  if (hatchId == 5) {
    // polymer: wider cross-hatch
    return max(iso128LineMask(u, spacing * 1.25, lineW), iso128LineMask(v, spacing * 1.25, lineW * 0.8));
  }
  // ansi31 default: single 45-degree line
  return iso128LineMask(u, spacing, lineW);
}

@fragment
fn fs_section_cap(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
  let hatchId = i32(round(capUniforms.params.y));
  let spacing = max(2.0, capUniforms.params.z);
  let angleRad = capUniforms.params.w;
  let mask = evalIso128Hatch(pos.xy, hatchId, spacing, angleRad);
  let baseRgb = capUniforms.capColor.rgb;
  let hatchRgb = baseRgb * 0.42;
  let rgb = mix(baseRgb, hatchRgb, mask * 0.78);
  return vec4<f32>(rgb, capUniforms.capColor.a);
}
`;
