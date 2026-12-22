// Automatic tangent-plane resolution for holes placed on curved faces (#4170, #1193).
// Keeps flat-face holes on the direct path (zero regression) while computing an
// orthonormal tangent-plane frame and associative `tangent-plane` + `hole` bindings
// for cylindrical, spherical, conical, or freeform faces.
import {
  evaluateTangentPlane,
  extractCurvedSurfaceCarrier,
  type Brep,
  type CurvedSurfaceCarrier,
  type Point,
} from '@barocss/cad';
import { bodyNodeOf, featureId } from '../doc/ids';
import type { DocPlane, StudioDoc } from '../doc/types';
import { partBreps, type BodyResult } from '../engine/evaluate';
import type { DisplayFace, DisplayMesh } from '../engine/mesh';
import type { Ctx, Values } from './commandsTypesAndContext';
import { roundFaceAxis } from './measure';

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

export interface CurvedHoleSupport {
  readonly bodyIndex: number;
  readonly faceIndex: number;
  readonly body: BodyResult;
  readonly face: DisplayFace;
  readonly faceNames: readonly string[];
  readonly carrier: CurvedSurfaceCarrier;
  readonly associativeReady: boolean;
  readonly initial: {
    readonly angleDeg: number;
    readonly elevationDeg: number;
    readonly x: number;
    readonly y: number;
  };
}

export interface EvaluatedCurvedHoleFrame {
  readonly plane: DocPlane;
  readonly uAxis: [number, number, number];
  readonly vAxis: [number, number, number];
  readonly normal: [number, number, number];
  readonly origin: [number, number, number];
  readonly angleDeg: number;
  readonly elevationDeg: number;
}

const EPS = 1e-9;
const RAD2DEG = 180 / Math.PI;
const DEG2RAD = Math.PI / 180;

const brepMapCache = new WeakMap<StudioDoc, ReadonlyMap<string, Brep>>();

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

function cross(a: Vec3, b: Vec3): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function sub(a: Vec3, b: Vec3): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function add(a: Vec3, b: Vec3): [number, number, number] {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function scale(a: Vec3, s: number): [number, number, number] {
  return [a[0] * s, a[1] * s, a[2] * s];
}

function norm(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

function normalize(a: Vec3): [number, number, number] | null {
  const len = norm(a);
  if (!Number.isFinite(len) || len <= EPS) return null;
  return [a[0] / len, a[1] / len, a[2] / len];
}

function r4(v: number): number {
  return Math.round(v * 1e4) / 1e4;
}

function buildFrame(origin: Vec3, rawNormal: Vec3, preferredU?: Vec3): OrthonormalPlaneFrame | null {
  const normal = normalize(rawNormal);
  if (!normal) return null;

  let uCandidate: [number, number, number] | null = null;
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

    let radialVec: [number, number, number];
    let origin: [number, number, number];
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

function getBrepMap(doc: StudioDoc): ReadonlyMap<string, Brep> {
  const cached = brepMapCache.get(doc);
  if (cached) return cached;
  const map = new Map<string, Brep>();
  try {
    for (const item of partBreps(doc)) {
      map.set(item.key, item.brep);
      const ref = bodyNodeOf(doc.nodes, item.key);
      if (ref) {
        map.set(featureId(doc.nodes, ref.node), item.brep);
      }
    }
  } catch {
    // Unresolved or synthetic documents fall back to DisplayMesh inspection.
  }
  brepMapCache.set(doc, map);
  return map;
}

function nativeFaceNamesOf(face: DisplayFace): string[] {
  if (face.nativeFaces?.length) {
    return [...new Set(face.nativeFaces.map(n => n.name).filter(Boolean))];
  }
  return [face.nativePlaneName ?? face.name].filter(
    (s): s is string => typeof s === 'string' && s.length > 0 && !s.includes('+'),
  );
}

function inferCarrierFromDisplayMesh(mesh: DisplayMesh, face: DisplayFace): CurvedSurfaceCarrier | null {
  if (face.kind !== 'curved' || face.facet || face.exact?.kind === 'plane') return null;

  const verts: Point[] = [];
  const norms: Point[] = [];
  const nVerts = Math.min(mesh.faceOfVertex.length, Math.floor(mesh.positions.length / 3));
  for (let i = 0; i < nVerts; i++) {
    if (mesh.faceOfVertex[i] !== face.index) continue;
    verts.push([mesh.positions[3 * i], mesh.positions[3 * i + 1], mesh.positions[3 * i + 2]]);
    if (3 * i + 2 < mesh.normals.length) {
      norms.push([mesh.normals[3 * i], mesh.normals[3 * i + 1], mesh.normals[3 * i + 2]]);
    }
  }

  const axialMid = (origin: Point, axis: Point): number => {
    if (!verts.length) return 0;
    let sMin = Infinity;
    let sMax = -Infinity;
    for (const p of verts) {
      const s = dot(sub(p, origin), axis);
      if (s < sMin) sMin = s;
      if (s > sMax) sMax = s;
    }
    return Number.isFinite(sMin) && Number.isFinite(sMax) ? 0.5 * (sMin + sMax) : 0;
  };

  if (face.exact?.kind === 'cylinder' && face.exact.r > EPS) {
    const axis = normalize(face.exact.a);
    if (!axis) return null;
    const origin: Point = [face.exact.c[0], face.exact.c[1], face.exact.c[2]];
    const outward: 1 | -1 = face.exact.out === -1 ? -1 : 1;
    return {
      kind: 'cylinder',
      origin,
      axis,
      radius: face.exact.r,
      outward,
      sMid: axialMid(origin, axis),
    };
  }

  const cylAxis = roundFaceAxis(mesh, face.index);
  if (cylAxis && typeof face.radius === 'number' && face.radius > EPS) {
    const axis = normalize(cylAxis.dir);
    if (!axis) return null;
    const origin: Point = [cylAxis.point[0], cylAxis.point[1], cylAxis.point[2]];
    let outward: 1 | -1 = 1;
    if (verts.length > 0 && norms.length > 0) {
      const rel = sub(verts[0], origin);
      const rad = sub(rel, scale(axis, dot(rel, axis)));
      if (dot(rad, norms[0]) < 0) outward = -1;
    }
    return {
      kind: 'cylinder',
      origin,
      axis,
      radius: face.radius,
      outward,
      sMid: axialMid(origin, axis),
    };
  }

  if (face.revolutionAxis && verts.length >= 3) {
    const rawAxis = normalize(face.revolutionAxis.a);
    if (!rawAxis) return null;
    const baseOrigin: Point = [face.revolutionAxis.c[0], face.revolutionAxis.c[1], face.revolutionAxis.c[2]];
    let sLo = Infinity;
    let sHi = -Infinity;
    let rAtLo = 0;
    let rAtHi = 0;
    for (const p of verts) {
      const rel = sub(p, baseOrigin);
      const s = dot(rel, rawAxis);
      const r = norm(sub(rel, scale(rawAxis, s)));
      if (s < sLo) { sLo = s; rAtLo = r; }
      if (s > sHi) { sHi = s; rAtHi = r; }
    }
    const ds = sHi - sLo;
    if (ds > 1e-4 && Math.max(rAtLo, rAtHi) > EPS) {
      const inc = rAtHi >= rAtLo;
      const axis: Point = inc ? rawAxis : scale(rawAxis, -1);
      const origin: Point = add(baseOrigin, scale(rawAxis, inc ? sLo : sHi));
      const r0 = Math.max(0, inc ? rAtLo : rAtHi);
      const r1 = Math.max(0, inc ? rAtHi : rAtLo);
      const halfAngle = Math.atan2(r1 - r0, ds);
      if (halfAngle > 1e-5 && halfAngle < Math.PI * 0.5 - 1e-5) {
        let outward: 1 | -1 = 1;
        if (norms.length > 0) {
          const rel = sub(verts[0], origin);
          const rad = normalize(sub(rel, scale(axis, dot(rel, axis))));
          if (rad && dot(rad, norms[0]) < 0) outward = -1;
        }
        let sMid = 0.5 * ds;
        if (r0 + sMid * Math.tan(halfAngle) <= 1e-4) sMid = 0.6 * ds;
        return {
          kind: 'cone',
          origin,
          axis,
          radius: r0,
          halfAngle,
          outward,
          sMid,
        };
      }
    }
  }

  if (typeof face.radius === 'number' && face.radius > EPS && verts.length >= 3 && norms.length === verts.length) {
    // Test spherical consistency across vertices (`center = P - sign * r * N`).
    for (const sign of [1, -1] as const) {
      let cx = 0;
      let cy = 0;
      let cz = 0;
      let count = 0;
      for (let i = 0; i < verts.length; i++) {
        const nUnit = normalize(norms[i]);
        if (!nUnit) continue;
        cx += verts[i][0] - sign * face.radius * nUnit[0];
        cy += verts[i][1] - sign * face.radius * nUnit[1];
        cz += verts[i][2] - sign * face.radius * nUnit[2];
        count++;
      }
      if (count < 3) continue;
      const center: Point = [cx / count, cy / count, cz / count];
      let maxResidual = 0;
      for (const p of verts) {
        const err = Math.abs(norm(sub(p, center)) - face.radius);
        if (err > maxResidual) maxResidual = err;
      }
      if (maxResidual <= Math.max(0.15, face.radius * 0.03)) {
        return {
          kind: 'sphere',
          center,
          radius: face.radius,
          outward: sign,
        };
      }
    }
  }

  return null;
}

/**
 * Projects a 3D pick point (or face fallback) onto `carrier` and computes initial
 * `(angleDeg, elevationDeg, x, y)` matching `@barocss/cad` `evaluateTangentPlane`.
 */
export function projectPointToCurvedHoleValues(
  carrier: CurvedSurfaceCarrier,
  pickPoint: Vec3 | undefined,
  faceFallbackNormal?: Vec3,
  snapStep = 0,
): { readonly angleDeg: number; readonly elevationDeg: number; readonly x: number; readonly y: number } {
  const snapCoord = (val: number): number =>
    snapStep > 0 && Number.isFinite(snapStep) ? Math.round(val / snapStep) * snapStep : r4(val);

  if (carrier.kind === 'cylinder') {
    const { origin: c, axis: a, radius: r, sMid } = carrier;
    let angleRad = 0;
    let surfacePt: Point | null = null;
    if (pickPoint && isFiniteVec3(pickPoint)) {
      const rel = sub(pickPoint, c);
      const sPick = dot(rel, a);
      const rad = sub(rel, scale(a, sPick));
      const rUnit = normalize(rad);
      if (rUnit) {
        surfacePt = add(add(c, scale(a, sPick)), scale(rUnit, r));
        angleRad = evaluateTangentPlane(carrier, { referencePoint: surfacePt }).angle;
      }
    }
    if (!surfacePt && faceFallbackNormal && isFiniteVec3(faceFallbackNormal)) {
      const rad = sub(faceFallbackNormal, scale(a, dot(faceFallbackNormal, a)));
      const rUnit = normalize(rad);
      if (rUnit) {
        const hintPt = add(add(c, scale(a, sMid)), scale(rUnit, r));
        angleRad = evaluateTangentPlane(carrier, { referencePoint: hintPt }).angle;
      }
    }
    const angleDeg = r4(angleRad * RAD2DEG);
    const evaluated = evaluateTangentPlane(carrier, { angle: angleDeg * DEG2RAD });
    const uAxis = evaluated.plane.xAxis;
    const vAxis = cross(evaluated.plane.normal, uAxis);
    if (!surfacePt) {
      return { angleDeg, elevationDeg: 0, x: 0, y: 0 };
    }
    const delta = sub(surfacePt, evaluated.plane.origin);
    return {
      angleDeg,
      elevationDeg: 0,
      x: 0,
      y: snapCoord(dot(delta, vAxis)),
    };
  }

  if (carrier.kind === 'cone') {
    const { origin: c, axis: a, radius: r0, halfAngle, sMid } = carrier;
    const ta = Math.tan(halfAngle);
    let angleRad = 0;
    let surfacePt: Point | null = null;
    if (pickPoint && isFiniteVec3(pickPoint)) {
      const rel = sub(pickPoint, c);
      const sPick = dot(rel, a);
      const rCone = Math.max(1e-3, r0 + sPick * ta);
      const rad = sub(rel, scale(a, sPick));
      const rUnit = normalize(rad);
      if (rUnit) {
        surfacePt = add(add(c, scale(a, sPick)), scale(rUnit, rCone));
        angleRad = evaluateTangentPlane(carrier, { referencePoint: surfacePt }).angle;
      }
    }
    if (!surfacePt && faceFallbackNormal && isFiniteVec3(faceFallbackNormal)) {
      const rad = sub(faceFallbackNormal, scale(a, dot(faceFallbackNormal, a)));
      const rUnit = normalize(rad);
      if (rUnit) {
        const rMid = Math.max(1e-3, r0 + sMid * ta);
        const hintPt = add(add(c, scale(a, sMid)), scale(rUnit, rMid));
        angleRad = evaluateTangentPlane(carrier, { referencePoint: hintPt }).angle;
      }
    }
    const angleDeg = r4(angleRad * RAD2DEG);
    const evaluated = evaluateTangentPlane(carrier, { angle: angleDeg * DEG2RAD });
    const uAxis = evaluated.plane.xAxis;
    const vAxis = cross(evaluated.plane.normal, uAxis);
    if (!surfacePt) {
      return { angleDeg, elevationDeg: 0, x: 0, y: 0 };
    }
    const delta = sub(surfacePt, evaluated.plane.origin);
    return {
      angleDeg,
      elevationDeg: 0,
      x: 0,
      y: snapCoord(dot(delta, vAxis)),
    };
  }

  // Sphere
  const { center } = carrier;
  let angleDeg = 0;
  let elevationDeg = 0;
  const candidate = pickPoint && isFiniteVec3(pickPoint)
    ? sub(pickPoint, center)
    : faceFallbackNormal && isFiniteVec3(faceFallbackNormal)
      ? [faceFallbackNormal[0], faceFallbackNormal[1], faceFallbackNormal[2]] as [number, number, number]
      : null;
  const uUnit = candidate ? normalize(candidate) : null;
  if (uUnit) {
    elevationDeg = r4(Math.asin(Math.max(-1, Math.min(1, uUnit[2]))) * RAD2DEG);
    angleDeg = r4(Math.atan2(uUnit[1], uUnit[0]) * RAD2DEG);
  }
  return { angleDeg, elevationDeg, x: 0, y: 0 };
}

/**
 * Resolves analytic curved-face support (`cylinder` | `cone` | `sphere`) for the currently
 * selected single face in `ctx`, returning `null` for planar, sheet, facet, or unsupported faces.
 */
export function resolveCurvedFaceHoleSupport(ctx: Ctx): CurvedHoleSupport | null {
  if (ctx.selection.faces.length !== 1) return null;
  const sel = ctx.selection.faces[0];
  const body = ctx.bodies[sel.body];
  const face = body?.mesh.faces[sel.face];
  if (!body || !face || body.topology?.kind === 'sheet') return null;
  if (face.kind !== 'curved' || face.facet || face.exact?.kind === 'plane') return null;

  const faceNames = nativeFaceNamesOf(face);
  let carrier: CurvedSurfaceCarrier | null = null;
  let associativeReady = false;

  if (body.ref && faceNames.length > 0) {
    const brepMap = getBrepMap(ctx.doc);
    const fid = featureId(ctx.doc.nodes, body.ref.node);
    const brep = brepMap.get(body.key) ?? brepMap.get(fid);
    if (brep) {
      try {
        carrier = extractCurvedSurfaceCarrier(brep, faceNames);
        associativeReady = true;
      } catch {
        // Underlying B-Rep rejected face (e.g. planar, torus, or general freeform NURBS).
        return null;
      }
    }
  }

  if (!carrier) {
    carrier = inferCarrierFromDisplayMesh(body.mesh, face);
  }
  if (!carrier) return null;

  const snapStep =
    ctx.pick && typeof ctx.holeSnapStep === 'number' && Number.isFinite(ctx.holeSnapStep) && ctx.holeSnapStep >= 0
      ? ctx.holeSnapStep
      : 0;
  const initial = projectPointToCurvedHoleValues(carrier, ctx.pick, face.normal, snapStep);

  return {
    bodyIndex: sel.body,
    faceIndex: sel.face,
    body,
    face,
    faceNames,
    carrier,
    associativeReady,
    initial,
  };
}

/** Evaluates the active orthonormal tangent `DocPlane` for `support` at `values`. */
export function evaluateCurvedHoleFrame(support: CurvedHoleSupport, values: Values): EvaluatedCurvedHoleFrame {
  const rawAngle = Number(values.angleDeg ?? support.initial.angleDeg);
  const angleDeg = Number.isFinite(rawAngle) ? rawAngle : support.initial.angleDeg;
  const rawElev = Number(values.elevationDeg ?? support.initial.elevationDeg);
  const elevationDeg =
    support.carrier.kind === 'sphere' && Number.isFinite(rawElev)
      ? Math.max(-90, Math.min(90, rawElev))
      : 0;

  const evaluated = evaluateTangentPlane(support.carrier, {
    angle: angleDeg * DEG2RAD,
    ...(support.carrier.kind === 'sphere' ? { elevation: elevationDeg * DEG2RAD } : {}),
  });
  const origin: [number, number, number] = [
    evaluated.plane.origin[0],
    evaluated.plane.origin[1],
    evaluated.plane.origin[2],
  ];
  const normal: [number, number, number] = [
    evaluated.plane.normal[0],
    evaluated.plane.normal[1],
    evaluated.plane.normal[2],
  ];
  const uAxis: [number, number, number] = [
    evaluated.plane.xAxis[0],
    evaluated.plane.xAxis[1],
    evaluated.plane.xAxis[2],
  ];
  const vAxis = cross(normal, uAxis);

  return {
    plane: { origin, normal, xAxis: uAxis },
    uAxis,
    vAxis,
    normal,
    origin,
    angleDeg,
    elevationDeg,
  };
}
