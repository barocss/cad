// Z-up orbit camera with perspective/orthographic projection. Matrices are column-major (WebGL).
import type { Vec3 } from '@barocss/cad-model/engine/mesh';
export { sub, dot, cross, unit as normalize } from '@barocss/cad-model/engine/vec3';
import { sub, dot, cross, unit as normalize } from '@barocss/cad-model/engine/vec3';
import type { ViewAngleLock } from './navigationPreferences';

export type Mat4 = Float32Array;
export type Quat = [number, number, number, number];
/** A rectangle in viewport fractions, measured from its top left. */
export type CameraFitArea = { left: number; right: number; top: number; bottom: number };
export interface OrbitOptions {
  pivot?: Vec3;
  freeOrbit?: boolean;
  lock?: Partial<ViewAngleLock>;
}
// The existing persisted RenderCamera admission (cad-model/engine/render.ts); no new camera state.
const MIN_DISTANCE = 1e-3;
const PITCH_LIMIT = Math.PI / 2 - 0.01;

const clampPitch = (p: number) => Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, p));

function axisAngleQuat(axis: Vec3, angle: number): Quat {
  const half = angle * 0.5, s = Math.sin(half), u = normalize(axis);
  return [u[0] * s, u[1] * s, u[2] * s, Math.cos(half)];
}

function normQuat(q: Quat): Quat {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

function mulQuat(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

function quatToBasis(q: Quat): { right: Vec3; up: Vec3; forward: Vec3 } {
  const [x, y, z, w] = normQuat(q);
  const xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z, wx = w * x, wy = w * y, wz = w * z;
  const right: Vec3 = normalize([1 - 2 * (yy + zz), 2 * (xy + wz), 2 * (xz - wy)]);
  const up: Vec3 = normalize([2 * (xy - wz), 1 - 2 * (xx + zz), 2 * (yz + wx)]);
  // Local -Z is camera forward; column 2 is back (+Z_cam).
  const back: Vec3 = [2 * (xz + wy), 2 * (yz - wx), 1 - 2 * (xx + yy)];
  const forward: Vec3 = normalize([-back[0], -back[1], -back[2]]);
  return { right, up, forward };
}

function basisToQuat(right: Vec3, up: Vec3, back: Vec3): Quat {
  const m00 = right[0], m10 = right[1], m20 = right[2];
  const m01 = up[0], m11 = up[1], m21 = up[2];
  const m02 = back[0], m12 = back[1], m22 = back[2];
  const trace = m00 + m11 + m22;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    return normQuat([(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25 * s]);
  }
  if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    return normQuat([0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]);
  }
  if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    return normQuat([(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s]);
  }
  const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
  return normQuat([(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s]);
}

function eulerBasis(yaw: number, pitch: number, roll = 0): { forward: Vec3; right: Vec3; up: Vec3; radial: Vec3 } {
  const cp = Math.cos(pitch);
  const radial: Vec3 = [cp * Math.cos(yaw), cp * Math.sin(yaw), Math.sin(pitch)];
  const forward: Vec3 = [-radial[0], -radial[1], -radial[2]];
  const r0 = normalize(cross(forward, [0, 0, 1]));
  const u0 = cross(r0, forward);
  if (!roll) return { forward, right: r0, up: u0, radial };
  const cr = Math.cos(roll), sr = Math.sin(roll);
  const right: Vec3 = normalize([r0[0] * cr + u0[0] * sr, r0[1] * cr + u0[1] * sr, r0[2] * cr + u0[2] * sr]);
  const up: Vec3 = normalize(cross(right, forward));
  return { forward, right, up, radial };
}

function eulerToQuat(yaw: number, pitch: number, roll = 0): Quat {
  const { right, up, radial } = eulerBasis(yaw, pitch, roll);
  return basisToQuat(right, up, radial);
}

export class OrbitCamera {
  target: Vec3 = [32, 16, 4];
  distance = 160;
  yaw = -Math.PI * 0.32;       // around +Z, from +X
  pitch = Math.PI * 0.2;       // above the XY plane
  roll = 0;
  fovY = (32 * Math.PI) / 180;
  ortho = false;
  aspect = 1;
  freeOrbit = false;
  viewAngleLock: ViewAngleLock = { yaw: false, pitch: false, roll: false };
  private q: Quat = eulerToQuat(-Math.PI * 0.32, Math.PI * 0.2, 0);
  private qEulerKey: [number, number, number] = [-Math.PI * 0.32, Math.PI * 0.2, 0];

  private ensureOrientation(): Quat {
    const k = this.qEulerKey;
    if (k[0] !== this.yaw || k[1] !== this.pitch || k[2] !== this.roll) {
      this.q = eulerToQuat(this.yaw, this.pitch, this.roll);
      k[0] = this.yaw; k[1] = this.pitch; k[2] = this.roll;
    }
    return this.q;
  }

  private setOrientationQuat(q: Quat): void {
    this.q = normQuat(q);
    const { forward, right, up } = quatToBasis(this.q);
    const radial: Vec3 = [-forward[0], -forward[1], -forward[2]];
    this.pitch = Math.asin(Math.max(-1, Math.min(1, radial[2])));
    if (Math.hypot(radial[0], radial[1]) > 1e-6) this.yaw = Math.atan2(radial[1], radial[0]);
    const hRight = cross(forward, [0, 0, 1]);
    if (Math.hypot(hRight[0], hRight[1], hRight[2]) > 1e-5) {
      const hr = normalize(hRight), hu = cross(hr, forward);
      this.roll = Math.atan2(dot(up, hr), dot(up, hu));
    }
    this.qEulerKey[0] = this.yaw; this.qEulerKey[1] = this.pitch; this.qEulerKey[2] = this.roll;
  }

  orientation(): Quat {
    return this.freeOrbit ? [...this.ensureOrientation()] as Quat : eulerToQuat(this.yaw, this.pitch, this.roll);
  }

  eye(): Vec3 {
    if (this.freeOrbit) {
      const { forward } = quatToBasis(this.ensureOrientation());
      return [
        this.target[0] - forward[0] * this.distance,
        this.target[1] - forward[1] * this.distance,
        this.target[2] - forward[2] * this.distance,
      ];
    }
    const cp = Math.cos(this.pitch);
    return [this.target[0] + this.distance * cp * Math.cos(this.yaw), this.target[1] + this.distance * cp * Math.sin(this.yaw), this.target[2] + this.distance * Math.sin(this.pitch)];
  }

  basis() {
    if (this.freeOrbit) {
      const { right, up, forward } = quatToBasis(this.ensureOrientation());
      const e: Vec3 = [
        this.target[0] - forward[0] * this.distance,
        this.target[1] - forward[1] * this.distance,
        this.target[2] - forward[2] * this.distance,
      ];
      return { eye: e, forward, right, up };
    }
    const e = this.eye();
    const f = normalize(sub(this.target, e));
    const r0 = normalize(cross(f, [0, 0, 1]));
    const u0 = cross(r0, f);
    if (!this.roll) return { eye: e, forward: f, right: r0, up: u0 };
    const cr = Math.cos(this.roll), sr = Math.sin(this.roll);
    const r: Vec3 = normalize([r0[0] * cr + u0[0] * sr, r0[1] * cr + u0[1] * sr, r0[2] * cr + u0[2] * sr]);
    const u = normalize(cross(r, f));
    return { eye: e, forward: f, right: r, up: u };
  }

  view(): Mat4 {
    const { eye, forward: f, right: r, up: u } = this.basis();
    return new Float32Array([r[0], u[0], -f[0], 0, r[1], u[1], -f[1], 0, r[2], u[2], -f[2], 0, -dot(r, eye), -dot(u, eye), dot(f, eye), 1]);
  }

  near() { return Math.max(Math.min(0.05, 0.05 * this.distance), this.distance * 0.01); }
  far() { return this.distance * 40 + 2000; }

  projection(): Mat4 {
    const n = this.near(), fa = this.far();
    if (this.ortho) {
      const h = this.distance * Math.tan(this.fovY / 2), w = h * this.aspect;
      return new Float32Array([1 / w, 0, 0, 0, 0, 1 / h, 0, 0, 0, 0, -2 / (fa - n), 0, 0, 0, -(fa + n) / (fa - n), 1]);
    }
    const t = 1 / Math.tan(this.fovY / 2);
    return new Float32Array([t / this.aspect, 0, 0, 0, 0, t, 0, 0, 0, 0, (fa + n) / (n - fa), -1, 0, 0, (2 * fa * n) / (n - fa), 0]);
  }

  viewProjection(): Mat4 { return mul(this.projection(), this.view()); }
  /**
   * The relative basis and projection for project: made again only when the camera has moved — project runs for
   * every edge end under a hover and every overlay point in a frame. Invalid bases retain the legacy matrix path.
   */
  private projector() {
    const k = this.projectorKey, t = this.target, o = this.ortho ? 1 : 0, f = this.freeOrbit ? 1 : 0;
    const q = this.freeOrbit ? this.ensureOrientation() : this.q;
    if ((!this.projectorData && !this.projectorMatrix) || k[0] !== t[0] || k[1] !== t[1] || k[2] !== t[2] || k[3] !== this.distance || k[4] !== this.yaw || k[5] !== this.pitch || k[6] !== this.fovY || k[7] !== o || k[8] !== this.aspect || k[9] !== this.roll || k[10] !== f || k[11] !== q[0] || k[12] !== q[1] || k[13] !== q[2] || k[14] !== q[3]) {
      k[0] = t[0]; k[1] = t[1]; k[2] = t[2]; k[3] = this.distance; k[4] = this.yaw; k[5] = this.pitch; k[6] = this.fovY; k[7] = o; k[8] = this.aspect;
      k[9] = this.roll; k[10] = f; k[11] = q[0]; k[12] = q[1]; k[13] = q[2]; k[14] = q[3];
      const b = this.basis(), projection = this.projection();
      if (b.eye.every(Number.isFinite) && b.forward.every(Number.isFinite) && b.right.every(Number.isFinite) && b.up.every(Number.isFinite)
        && (b.forward[0] !== 0 || b.forward[1] !== 0 || b.forward[2] !== 0)
        && (b.right[0] !== 0 || b.right[1] !== 0 || b.right[2] !== 0)
        && (b.up[0] !== 0 || b.up[1] !== 0 || b.up[2] !== 0)
        && projection.every(Number.isFinite) && projection[0] !== 0 && projection[5] !== 0) {
        this.projectorData = { ...b, projection }; this.projectorMatrix = null;
      } else { this.projectorData = null; this.projectorMatrix = this.viewProjection(); }
    }
    return this.projectorData;
  }
  private projectorKey = new Float64Array(15);
  private projectorMatrix: Mat4 | null = null;
  private projectorData: { eye: Vec3; forward: Vec3; right: Vec3; up: Vec3; projection: Mat4 } | null = null;

  orbit(dx: number, dy: number, options?: OrbitOptions) {
    const free = options?.freeOrbit ?? this.freeOrbit;
    const lock: ViewAngleLock = {
      yaw: options?.lock?.yaw ?? this.viewAngleLock.yaw,
      pitch: options?.lock?.pitch ?? this.viewAngleLock.pitch,
      roll: options?.lock?.roll ?? this.viewAngleLock.roll,
    };
    const dYaw = lock.yaw ? 0 : -dx * 0.008;
    const dPitch = lock.pitch ? 0 : dy * 0.008;
    if (dYaw === 0 && dPitch === 0) return;

    const pivot = options?.pivot;
    const b0 = pivot ? this.basis() : null;
    const target0 = pivot ? ([...this.target] as Vec3) : null;

    if (free) {
      let q = this.ensureOrientation();
      const bCur = quatToBasis(q);
      if (dYaw !== 0) q = normQuat(mulQuat(axisAngleQuat(bCur.up, dYaw), q));
      if (dPitch !== 0) {
        const r1 = quatToBasis(q).right;
        q = normQuat(mulQuat(axisAngleQuat(r1, -dPitch), q));
      }
      if (lock.roll) {
        const b1 = quatToBasis(q);
        const h = cross(b1.forward, [0, 0, 1]);
        if (Math.hypot(h[0], h[1], h[2]) > 1e-5) {
          let hr = normalize(h);
          if (dot(hr, b1.right) < 0) hr = [-hr[0], -hr[1], -hr[2]];
          const hu = normalize(cross(hr, b1.forward));
          q = basisToQuat(hr, hu, [-b1.forward[0], -b1.forward[1], -b1.forward[2]]);
        }
      }
      this.setOrientationQuat(q);
    } else {
      if (!lock.yaw) this.yaw += dYaw;
      if (!lock.pitch) this.pitch = clampPitch(this.pitch + dPitch);
      this.q = eulerToQuat(this.yaw, this.pitch, this.roll);
      this.qEulerKey[0] = this.yaw; this.qEulerKey[1] = this.pitch; this.qEulerKey[2] = this.roll;
    }

    if (pivot && b0 && target0) this.applyPivotRotation(pivot, b0, target0);
  }

  rotateRoll(deltaRad: number, options?: Pick<OrbitOptions, 'pivot' | 'freeOrbit' | 'lock'>) {
    const lockRoll = options?.lock?.roll ?? this.viewAngleLock.roll;
    if (lockRoll || deltaRad === 0) return;
    const pivot = options?.pivot;
    const b0 = pivot ? this.basis() : null;
    const target0 = pivot ? ([...this.target] as Vec3) : null;
    if (options?.freeOrbit ?? this.freeOrbit) {
      const bCur = quatToBasis(this.ensureOrientation());
      this.setOrientationQuat(normQuat(mulQuat(axisAngleQuat(bCur.forward, deltaRad), this.q)));
    } else {
      this.roll += deltaRad;
      this.q = eulerToQuat(this.yaw, this.pitch, this.roll);
      this.qEulerKey[0] = this.yaw; this.qEulerKey[1] = this.pitch; this.qEulerKey[2] = this.roll;
    }
    if (pivot && b0 && target0) this.applyPivotRotation(pivot, b0, target0);
  }

  private applyPivotRotation(
    pivot: Vec3,
    b0: { right: Vec3; up: Vec3; forward: Vec3 },
    target0: Vec3,
  ) {
    const dxp = target0[0] - pivot[0], dyp = target0[1] - pivot[1], dzp = target0[2] - pivot[2];
    if (dxp === 0 && dyp === 0 && dzp === 0) return;
    const b1 = this.basis();
    const cx = dxp * b0.right[0] + dyp * b0.right[1] + dzp * b0.right[2];
    const cy = dxp * b0.up[0] + dyp * b0.up[1] + dzp * b0.up[2];
    const cz = dxp * b0.forward[0] + dyp * b0.forward[1] + dzp * b0.forward[2];
    this.target = [
      pivot[0] + cx * b1.right[0] + cy * b1.up[0] + cz * b1.forward[0],
      pivot[1] + cx * b1.right[1] + cy * b1.up[1] + cz * b1.forward[1],
      pivot[2] + cx * b1.right[2] + cy * b1.up[2] + cz * b1.forward[2],
    ];
  }

  pan(dx: number, dy: number, viewportHeight: number) {
    const { right, up } = this.basis();
    const scale = (2 * this.distance * Math.tan(this.fovY / 2)) / viewportHeight;
    for (let k = 0; k < 3; k++) this.target[k] += (-dx * right[k] + dy * up[k]) * scale;
  }

  /** Zoom toward the point under the cursor (ndc in -1..1). */
  zoom(factor: number, ndcX: number, ndcY: number) {
    const { right, up } = this.basis();
    const h = this.distance * Math.tan(this.fovY / 2), w = h * this.aspect;
    const before = this.distance;
    this.distance = Math.max(MIN_DISTANCE, Math.min(20000, this.distance * factor));
    const shift = 1 - this.distance / before;
    for (let k = 0; k < 3; k++) this.target[k] += (ndcX * w * right[k] + ndcY * h * up[k]) * shift;
  }

  fit(min: Vec3, max: Vec3, area?: CameraFitArea) {
    let valid = true;
    for (let k = 0; k < 3; k++) if (!Number.isFinite(min[k]) || !Number.isFinite(max[k]) || min[k] > max[k]) valid = false;
    let radius = 1, centre: Vec3 | undefined;
    if (valid) {
      const measured = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2;
      const target: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
      if (Number.isFinite(measured) && target.every(Number.isFinite)) { radius = measured || 1; this.target = centre = target; }
    }
    this.distance = Math.max(MIN_DISTANCE, (radius / Math.sin(this.fovY / 2)) * 1.15 / Math.min(1, this.aspect));
    if (area && centre) this.fitArea(min, max, centre, area);
  }

  private fitArea(min: Vec3, max: Vec3, centre: Vec3, area: CameraFitArea) {
    const yScale = Math.tan(this.fovY / 2), xScale = yScale * this.aspect;
    const left = (2 * area.left - 1) * xScale, right = (2 * area.right - 1) * xScale;
    const bottom = (1 - 2 * area.bottom) * yScale, top = (1 - 2 * area.top) * yScale;
    if (![left, right, bottom, top].every(Number.isFinite) || !(left < right && bottom < top)) return;
    const midX = (left + right) / 2, midY = (bottom + top) / 2;
    // Derive the fit basis from the angles so subtracting large world positions does not affect it.
    const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw), cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const forward: Vec3 = [-cp * cy, -cp * sy, -sp];
    const side: Vec3 = [-sy, cy, 0], up: Vec3 = [-sp * cy, -sp * sy, cp];
    let distance = this.distance;
    for (let i = 0; i < 8; i++) {
      const corner: Vec3 = [(i & 1 ? max[0] : min[0]) - centre[0], (i & 2 ? max[1] : min[1]) - centre[1], (i & 4 ? max[2] : min[2]) - centre[2]];
      const x = dot(corner, side), y = dot(corner, up), z = this.ortho ? 0 : dot(corner, forward);
      // At distance D the corner's horizontal slope is (x + midX * D) / (D + z).
      // Solve the left and right bounds for D. The same bounds apply vertically.
      distance = Math.max(distance, (left * z - x) / (midX - left), (x - right * z) / (right - midX),
        (bottom * z - y) / (midY - bottom), (y - top * z) / (top - midY));
    }
    const target: Vec3 = [0, 1, 2].map(i => centre[i] - distance * (midX * side[i] + midY * up[i])) as Vec3;
    if (Number.isFinite(distance) && target.every(Number.isFinite)) {
      this.distance = distance;
      this.target = target;
    }
  }

  /**
   * Frames a rectangle of the plane z (call after setView) so it fits the free part of the viewport:
   * `insetLeft` / `insetRight` are the fractions of the width covered by floating panels.
   */
  frameRect(min: [number, number], max: [number, number], z: number, insetLeft = 0, insetRight = 0, margin = 1.2) {
    this.frameAt([(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, z], [max[0] - min[0], max[1] - min[1]], insetLeft, insetRight, margin);
  }

  /** Frames a span (width along the view's right, height along its up) centred on a point, as frameRect. */
  frameAt(centre: Vec3, span: [number, number], insetLeft = 0, insetRight = 0, margin = 1.2) {
    if (!centre.every(Number.isFinite)) return;
    const free = Math.max(0.3, 1 - insetLeft - insetRight), t = Math.tan(this.fovY / 2);
    const small = Number.isFinite(span[0]) && Number.isFinite(span[1]) && span[0] >= 0 && span[1] >= 0 && span[0] < 1 && span[1] < 1 && (span[0] > 0 || span[1] > 0);
    const spanX = (small ? span[0] : Math.max(1, Number.isFinite(span[0]) ? span[0] : 1)) * margin;
    const spanY = (small ? span[1] : Math.max(1, Number.isFinite(span[1]) ? span[1] : 1)) * margin;
    this.distance = Math.max(MIN_DISTANCE, spanY / (2 * t), spanX / (2 * t * this.aspect * free));
    this.target = [...centre] as Vec3;
    // Shift so the rectangle's centre lands in the middle of the free band, not of the canvas.
    const { right } = this.basis(), halfWidth = this.distance * t * this.aspect, ndc = insetLeft - insetRight;
    for (let k = 0; k < 3; k++) this.target[k] -= right[k] * ndc * halfWidth;
  }

  /** Looks straight at a plane from the side its normal points to (a horizontal one as a top or bottom view). */
  faceNormal(normal: Vec3) {
    if (Math.abs(normal[2]) > 0.999) { this.setView(normal[2] > 0 ? 'top' : 'bottom'); return; }
    this.yaw = Math.atan2(normal[1], normal[0]);
    this.pitch = Math.max(-Math.PI / 2 + 0.01, Math.min(Math.PI / 2 - 0.01, Math.asin(normal[2])));
    this.roll = 0;
  }

  setView(name: 'iso' | 'iso-bottom' | 'top' | 'front' | 'right' | 'bottom' | 'back' | 'left') {
    const views = { iso: [-0.32, 0.2], 'iso-bottom': [-0.32, -0.2], top: [-0.5, 0.4999], bottom: [-0.5, -0.4999],
      front: [-0.5, 0], back: [0.5, 0], right: [0, 0], left: [1, 0] } as const;
    const [y, p] = views[name];
    this.yaw = Math.PI * y; this.pitch = Math.PI * p; this.roll = 0;
  }

  /** World-space ray through a pixel. */
  ray(ndcX: number, ndcY: number): { origin: Vec3; dir: Vec3 } {
    const { eye, forward, right, up } = this.basis();
    const h = Math.tan(this.fovY / 2), w = h * this.aspect;
    if (this.ortho) {
      const s = this.distance;
      const origin: Vec3 = [0, 1, 2].map(k => eye[k] + (ndcX * w * right[k] + ndcY * h * up[k]) * s) as Vec3;
      return { origin, dir: forward };
    }
    return { origin: eye, dir: normalize([0, 1, 2].map(k => forward[k] + ndcX * w * right[k] + ndcY * h * up[k]) as Vec3) };
  }

  /** Project a world point to CSS pixels. */
  project(p: Vec3, width: number, height: number): [number, number, number] {
    const b = this.projector();
    if (b) {
      const dx = p[0] - b.eye[0], dy = p[1] - b.eye[1], dz = p[2] - b.eye[2], P = b.projection;
      const x = P[0] * (dx * b.right[0] + dy * b.right[1] + dz * b.right[2]);
      const y = P[5] * (dx * b.up[0] + dy * b.up[1] + dz * b.up[2]);
      const viewZ = -(dx * b.forward[0] + dy * b.forward[1] + dz * b.forward[2]);
      const z = P[10] * viewZ + P[14], w = this.ortho ? 1 : -viewZ;
      return [(x / w * 0.5 + 0.5) * width, (1 - (y / w * 0.5 + 0.5)) * height, z / w];
    }
    const m = this.projectorMatrix!;
    const x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
    const y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
    const z = m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14];
    const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
    return [(x / w * 0.5 + 0.5) * width, (1 - (y / w * 0.5 + 0.5)) * height, z / w];
  }
}

export function mul(a: Mat4, b: Mat4): Mat4 {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
    o[c * 4 + r] = s;
  }
  return o;
}

