// Automatic tangent-plane resolution for holes placed on curved faces (#4170).
// Keeps flat-face holes on the direct path (zero regression) while computing an
// orthonormal tangent-plane frame for cylindrical, spherical, conical, or freeform faces.

export type Vec3 = readonly [number, number, number];

export type HoleFaceInput =
  | {
      readonly kind: 'plane';
      readonly origin: Vec3;
      readonly normal: Vec3;
    }
  | {
      readonly kind: 'cylinder';
      readonly axisOrigin: Vec3;
      readonly axisDirection: Vec3;
      readonly radiusMM: number;
      readonly pickPoint?: Vec3;
      readonly radialHint?: Vec3;
    }
  | {
      readonly kind: 'sphere';
      readonly center: Vec3;
      readonly radiusMM: number;
      readonly pickPoint: Vec3;
    }
  | {
      readonly kind: 'cone' | 'freeform';
      readonly pickPoint: Vec3;
      readonly surfaceNormal: Vec3;
    };

export interface OrthonormalPlaneFrame {
  readonly origin: Vec3;
  readonly normal: Vec3;
  readonly uAxis: Vec3;
  readonly vAxis: Vec3;
}

export type HoleSupportErrorCode =
  | 'INVALID_VECTOR'
  | 'INVALID_RADIUS'
  | 'DEGENERATE_NORMAL'
  | 'MISSING_PICK_POINT';

export type HoleSupportResolution =
  | {
      readonly ok: true;
      readonly mode: 'direct-flat' | 'auto-tangent-plane';
      readonly requiresTangentPlane: boolean;
      readonly faceKind: HoleFaceInput['kind'];
      readonly plane: OrthonormalPlaneFrame;
      readonly suggestedPlaneNodeKind: 'face' | 'tangent-plane';
    }
  | {
      readonly ok: false;
      readonly code: HoleSupportErrorCode;
      readonly message: string;
    };

export interface TangentPlaneHoleSpec {
  readonly diameterMM: number;
  readonly depthMM?: number;
  readonly throughAll?: boolean;
  readonly offsetMM?: number;
}

export interface TangentPlaneHolePlan {
  readonly mode: 'direct-flat' | 'auto-tangent-plane';
  readonly requiresTangentPlane: boolean;
  readonly plane: OrthonormalPlaneFrame;
  readonly holeCenter: Vec3;
  readonly drillDirection: Vec3;
  readonly diameterMM: number;
  readonly depthMM?: number;
  readonly throughAll: boolean;
}

const EPS = 1e-9;

function isFiniteVec3(v: Vec3 | undefined): v is Vec3 {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    Number.isFinite(v[0]) &&
    Number.isFinite(v[1]) &&
    Number.isFinite(v[2])
  );
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function scale(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}

function norm(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

function normalize(a: Vec3): Vec3 | null {
  const len = norm(a);
  if (!Number.isFinite(len) || len <= EPS) return null;
  return [a[0] / len, a[1] / len, a[2] / len];
}

function buildFrame(origin: Vec3, rawNormal: Vec3, preferredU?: Vec3): OrthonormalPlaneFrame | null {
  const normal = normalize(rawNormal);
  if (!normal) return null;

  let uCandidate: Vec3 | null = null;
  if (preferredU && isFiniteVec3(preferredU)) {
    const proj = sub(preferredU, scale(normal, dot(preferredU, normal)));
    uCandidate = normalize(proj);
  }
  if (!uCandidate) {
    const fallback: Vec3 = Math.abs(normal[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    uCandidate = normalize(cross(fallback, normal));
  }
  if (!uCandidate) return null;
  const vAxis = normalize(cross(normal, uCandidate));
  if (!vAxis) return null;
  return { origin, normal, uAxis: uCandidate, vAxis };
}

export function resolveHoleSupportPlane(face: HoleFaceInput): HoleSupportResolution {
  if (face.kind === 'plane') {
    if (!isFiniteVec3(face.origin) || !isFiniteVec3(face.normal)) {
      return {
        ok: false,
        code: 'INVALID_VECTOR',
        message: 'Planar face origin and normal must be finite 3D vectors.',
      };
    }
    const plane = buildFrame(face.origin, face.normal);
    if (!plane) {
      return {
        ok: false,
        code: 'DEGENERATE_NORMAL',
        message: 'Planar face normal has zero length.',
      };
    }
    return {
      ok: true,
      mode: 'direct-flat',
      requiresTangentPlane: false,
      faceKind: 'plane',
      plane,
      suggestedPlaneNodeKind: 'face',
    };
  }

  if (face.kind === 'cylinder') {
    if (!isFiniteVec3(face.axisOrigin) || !isFiniteVec3(face.axisDirection)) {
      return {
        ok: false,
        code: 'INVALID_VECTOR',
        message: 'Cylinder axis origin and direction must be finite 3D vectors.',
      };
    }
    if (!Number.isFinite(face.radiusMM) || face.radiusMM <= EPS) {
      return {
        ok: false,
        code: 'INVALID_RADIUS',
        message: 'Cylinder radiusMM must be a finite positive number.',
      };
    }
    const axis = normalize(face.axisDirection);
    if (!axis) {
      return {
        ok: false,
        code: 'DEGENERATE_NORMAL',
        message: 'Cylinder axis direction has zero length.',
      };
    }

    let radialVec: Vec3;
    let origin: Vec3;
    if (face.pickPoint !== undefined) {
      if (!isFiniteVec3(face.pickPoint)) {
        return {
          ok: false,
          code: 'INVALID_VECTOR',
          message: 'Cylinder pickPoint must be a finite 3D vector.',
        };
      }
      const delta = sub(face.pickPoint, face.axisOrigin);
      const axial = scale(axis, dot(delta, axis));
      const radial = sub(delta, axial);
      const rUnit = normalize(radial);
      if (!rUnit) {
        return {
          ok: false,
          code: 'DEGENERATE_NORMAL',
          message: 'Cylinder pickPoint lies directly on the axis.',
        };
      }
      radialVec = rUnit;
      origin = add(add(face.axisOrigin, axial), scale(rUnit, face.radiusMM));
    } else if (face.radialHint !== undefined) {
      if (!isFiniteVec3(face.radialHint)) {
        return {
          ok: false,
          code: 'INVALID_VECTOR',
          message: 'Cylinder radialHint must be a finite 3D vector.',
        };
      }
      const radial = sub(face.radialHint, scale(axis, dot(face.radialHint, axis)));
      const rUnit = normalize(radial);
      if (!rUnit) {
        return {
          ok: false,
          code: 'DEGENERATE_NORMAL',
          message: 'Cylinder radialHint is parallel to the axis.',
        };
      }
      radialVec = rUnit;
      origin = add(face.axisOrigin, scale(rUnit, face.radiusMM));
    } else {
      return {
        ok: false,
        code: 'MISSING_PICK_POINT',
        message: 'Cylinder tangent plane resolution requires pickPoint or radialHint.',
      };
    }

    const plane = buildFrame(origin, radialVec, axis);
    if (!plane) {
      return {
        ok: false,
        code: 'DEGENERATE_NORMAL',
        message: 'Could not construct orthonormal frame on cylindrical face.',
      };
    }
    return {
      ok: true,
      mode: 'auto-tangent-plane',
      requiresTangentPlane: true,
      faceKind: 'cylinder',
      plane,
      suggestedPlaneNodeKind: 'tangent-plane',
    };
  }

  if (face.kind === 'sphere') {
    if (!isFiniteVec3(face.center) || !isFiniteVec3(face.pickPoint)) {
      return {
        ok: false,
        code: 'INVALID_VECTOR',
        message: 'Sphere center and pickPoint must be finite 3D vectors.',
      };
    }
    if (!Number.isFinite(face.radiusMM) || face.radiusMM <= EPS) {
      return {
        ok: false,
        code: 'INVALID_RADIUS',
        message: 'Sphere radiusMM must be a finite positive number.',
      };
    }
    const radial = normalize(sub(face.pickPoint, face.center));
    if (!radial) {
      return {
        ok: false,
        code: 'DEGENERATE_NORMAL',
        message: 'Sphere pickPoint coincides with center.',
      };
    }
    const origin = add(face.center, scale(radial, face.radiusMM));
    const plane = buildFrame(origin, radial);
    if (!plane) {
      return {
        ok: false,
        code: 'DEGENERATE_NORMAL',
        message: 'Could not construct orthonormal frame on spherical face.',
      };
    }
    return {
      ok: true,
      mode: 'auto-tangent-plane',
      requiresTangentPlane: true,
      faceKind: 'sphere',
      plane,
      suggestedPlaneNodeKind: 'tangent-plane',
    };
  }

  if (!isFiniteVec3(face.pickPoint) || !isFiniteVec3(face.surfaceNormal)) {
    return {
      ok: false,
      code: 'INVALID_VECTOR',
      message: 'Curved face pickPoint and surfaceNormal must be finite 3D vectors.',
    };
  }
  const plane = buildFrame(face.pickPoint, face.surfaceNormal);
  if (!plane) {
    return {
      ok: false,
      code: 'DEGENERATE_NORMAL',
      message: 'Curved face surfaceNormal has zero length.',
    };
  }
  return {
    ok: true,
    mode: 'auto-tangent-plane',
    requiresTangentPlane: true,
    faceKind: face.kind,
    plane,
    suggestedPlaneNodeKind: 'tangent-plane',
  };
}

export function buildTangentPlaneHolePlan(
  face: HoleFaceInput,
  spec: TangentPlaneHoleSpec,
): { readonly ok: true; readonly plan: TangentPlaneHolePlan } | { readonly ok: false; readonly code: HoleSupportErrorCode | 'INVALID_DIAMETER'; readonly message: string } {
  if (!Number.isFinite(spec.diameterMM) || spec.diameterMM <= EPS) {
    return {
      ok: false,
      code: 'INVALID_DIAMETER',
      message: 'Hole diameterMM must be a finite positive number.',
    };
  }
  const support = resolveHoleSupportPlane(face);
  if (!support.ok) return support;

  const offset = spec.offsetMM ?? 0;
  const holeCenter = add(support.plane.origin, scale(support.plane.normal, offset));
  const drillDirection: Vec3 = [
    support.plane.normal[0] === 0 ? 0 : -support.plane.normal[0],
    support.plane.normal[1] === 0 ? 0 : -support.plane.normal[1],
    support.plane.normal[2] === 0 ? 0 : -support.plane.normal[2],
  ];
  return {
    ok: true,
    plan: {
      mode: support.mode,
      requiresTangentPlane: support.requiresTangentPlane,
      plane: support.plane,
      holeCenter,
      drillDirection,
      diameterMM: spec.diameterMM,
      ...(spec.depthMM !== undefined ? { depthMM: spec.depthMM } : {}),
      throughAll: spec.throughAll ?? spec.depthMM === undefined,
    },
  };
}
