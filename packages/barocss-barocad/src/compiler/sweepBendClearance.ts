import type { SketchRecord } from './types.js';

type Vec3 = readonly [number, number, number];

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: Vec3, b: Vec3): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function sub3(a: Vec3, b: Vec3): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function add3(a: Vec3, b: Vec3): [number, number, number] {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function scale3(v: Vec3, s: number): [number, number, number] {
  return [v[0] * s, v[1] * s, v[2] * s];
}

function len3(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2]);
}

function unit3(v: Vec3): [number, number, number] {
  const l = len3(v);
  return l > 1e-12 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 1];
}

function defaultPerpAxis(t0: Vec3): [number, number, number] {
  const ref: Vec3 = Math.abs(t0[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  return unit3(sub3(ref, scale3(t0, dot3(ref, t0))));
}

function angleInSweep(angle: number, startAngle: number, sweep: number): boolean {
  const twoPi = Math.PI * 2;
  if (Math.abs(sweep) >= twoPi - 1e-9) return true;
  if (sweep > 0) {
    let delta = (angle - startAngle) % twoPi;
    if (delta < 0) delta += twoPi;
    return delta <= sweep + 1e-9;
  }
  let delta = (startAngle - angle) % twoPi;
  if (delta < 0) delta += twoPi;
  return delta <= -sweep + 1e-9;
}

interface ProfileSupport2D {
  readonly centroid: readonly [number, number];
  readonly bounds: { readonly minX: number; readonly maxX: number; readonly minY: number; readonly maxY: number };
  readonly support: (dx: number, dy: number) => number;
}

function buildProfileSupport2D(profileSk: SketchRecord): ProfileSupport2D | null {
  const spec = profileSk.analyticSpec;
  if (spec) {
    const { cx, cy } = spec;
    if (spec.kind === 'circle') {
      const { r } = spec;
      return {
        centroid: [cx, cy],
        bounds: { minX: cx - r, maxX: cx + r, minY: cy - r, maxY: cy + r },
        support: (dx, dy) => cx * dx + cy * dy + r * Math.hypot(dx, dy),
      };
    }
    if (spec.kind === 'ellipse') {
      const { rx, ry } = spec;
      return {
        centroid: [cx, cy],
        bounds: { minX: cx - rx, maxX: cx + rx, minY: cy - ry, maxY: cy + ry },
        support: (dx, dy) => cx * dx + cy * dy + Math.hypot(rx * dx, ry * dy),
      };
    }
    if (spec.kind === 'rect') {
      const r = spec.r && spec.r > 0 ? Math.min(spec.r, spec.w / 2, spec.h / 2) : 0;
      const hx = Math.max(0, spec.w / 2 - r);
      const hy = Math.max(0, spec.h / 2 - r);
      return {
        centroid: [cx, cy],
        bounds: {
          minX: cx - spec.w / 2,
          maxX: cx + spec.w / 2,
          minY: cy - spec.h / 2,
          maxY: cy + spec.h / 2,
        },
        support: (dx, dy) => cx * dx + cy * dy + Math.abs(dx) * hx + Math.abs(dy) * hy + r * Math.hypot(dx, dy),
      };
    }
    if (spec.kind === 'slot') {
      const wide = spec.w >= spec.h;
      const r = (wide ? spec.h : spec.w) / 2;
      const halfFlat = Math.abs(spec.w - spec.h) / 2;
      return {
        centroid: [cx, cy],
        bounds: {
          minX: cx - spec.w / 2,
          maxX: cx + spec.w / 2,
          minY: cy - spec.h / 2,
          maxY: cy + spec.h / 2,
        },
        support: (dx, dy) =>
          cx * dx + cy * dy + (wide ? Math.abs(dx) : Math.abs(dy)) * halfFlat + r * Math.hypot(dx, dy),
      };
    }
  }

  const node = profileSk.profileNode;
  if (node.profile === 'polygon' && node.points && node.points.length >= 3) {
    const pts = node.points.map(([x, y]) => [Number(x), Number(y)] as const);
    let twiceArea = 0;
    let cxAcc = 0;
    let cyAcc = 0;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      const [x0, y0] = pts[i];
      const [x1, y1] = pts[(i + 1) % pts.length];
      if (x0 < minX) minX = x0;
      if (x0 > maxX) maxX = x0;
      if (y0 < minY) minY = y0;
      if (y0 > maxY) maxY = y0;
      const cross = x0 * y1 - x1 * y0;
      twiceArea += cross;
      cxAcc += (x0 + x1) * cross;
      cyAcc += (y0 + y1) * cross;
    }
    const cx = Math.abs(twiceArea) > 1e-9
      ? cxAcc / (3 * twiceArea)
      : pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const cy = Math.abs(twiceArea) > 1e-9
      ? cyAcc / (3 * twiceArea)
      : pts.reduce((s, p) => s + p[1], 0) / pts.length;
    return {
      centroid: [cx, cy],
      bounds: { minX, maxX, minY, maxY },
      support: (dx, dy) => {
        let best = -Infinity;
        for (const [x, y] of pts) {
          const proj = x * dx + y * dy;
          if (proj > best) best = proj;
        }
        return best;
      },
    };
  }

  if (node.profile === 'loop' && node.segments && node.segments.length >= 1) {
    interface ArcSpec2D {
      readonly cx: number;
      readonly cy: number;
      readonly r: number;
      readonly a0: number;
      readonly sweep: number;
    }
    const pts: [number, number][] = [];
    const arcs: ArcSpec2D[] = [];
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    const track = (x: number, y: number): void => {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    };
    const segs = node.segments;
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      const nextSeg = segs[(i + 1) % segs.length];
      const sx = Number(seg.start[0]);
      const sy = Number(seg.start[1]);
      pts.push([sx, sy]);
      track(sx, sy);
      if (seg.kind === 'arc') {
        const cx = Number(seg.center[0]);
        const cy = Number(seg.center[1]);
        const r = Math.hypot(sx - cx, sy - cy);
        const ex = seg.end ? Number(seg.end[0]) : Number(nextSeg.start[0]);
        const ey = seg.end ? Number(seg.end[1]) : Number(nextSeg.start[1]);
        track(ex, ey);
        const a0 = Math.atan2(sy - cy, sx - cx);
        let a1 = Math.atan2(ey - cy, ex - cx);
        if (seg.direction === 'ccw' && a1 <= a0 + 1e-12) a1 += Math.PI * 2;
        if (seg.direction === 'cw' && a1 >= a0 - 1e-12) a1 -= Math.PI * 2;
        const sweep = a1 - a0;
        arcs.push({ cx, cy, r, a0, sweep });
        const aMid = a0 + sweep * 0.5;
        pts.push([cx + r * Math.cos(aMid), cy + r * Math.sin(aMid)]);
        for (const card of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
          if (angleInSweep(card, a0, sweep)) {
            track(cx + r * Math.cos(card), cy + r * Math.sin(card));
          }
        }
      } else if (seg.kind === 'nurbs') {
        for (const cp of seg.controlPoints) {
          const x = Number(cp[0]);
          const y = Number(cp[1]);
          pts.push([x, y]);
          track(x, y);
        }
      }
    }
    if (pts.length === 0) return null;
    const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    return {
      centroid: [cx, cy],
      bounds: { minX, maxX, minY, maxY },
      support: (dx, dy) => {
        let best = -Infinity;
        for (const [x, y] of pts) {
          const proj = x * dx + y * dy;
          if (proj > best) best = proj;
        }
        const dirLen = Math.hypot(dx, dy);
        if (dirLen > 1e-12 && arcs.length > 0) {
          const dirAngle = Math.atan2(dy, dx);
          for (const arc of arcs) {
            if (angleInSweep(dirAngle, arc.a0, arc.sweep)) {
              const proj = arc.cx * dx + arc.cy * dy + arc.r * dirLen;
              if (proj > best) best = proj;
            }
          }
        }
        return best;
      },
    };
  }

  return null;
}

/**
 * Computes the exact maximum inward cross-section extent (mm) projected into each corner's
 * local bend plane along a 3D filleted polyline sweep path using exact RMF transport.
 *
 * Unlike an isotropic circumradius check (`Math.hypot(w/2, h/2)`), this evaluates the directional
 * support function of the cross-section along each bend's inward curvature normal, allowing flat
 * straps (e.g. 10x4 mm bending in the 4 mm thickness plane with `corner_r=3 mm > 2 mm`) while
 * still rejecting genuine inner-wall self-intersections (`corner_r <= bendHalfExtent`).
 */
export function computeMaxSweepBendExtent(
  profileSk: SketchRecord,
  pathPoints3D: readonly Vec3[],
): number {
  const m = pathPoints3D.length;
  if (m < 3) return 0;
  const profile = buildProfileSupport2D(profileSk);
  if (!profile) return 0;

  const segDirs: [number, number, number][] = [];
  for (let i = 0; i < m - 1; i++) {
    const dv = sub3(pathPoints3D[i + 1], pathPoints3D[i]);
    const segLen = len3(dv);
    if (!(segLen > 1e-9)) return 0;
    segDirs.push([dv[0] / segLen, dv[1] / segLen, dv[2] / segLen]);
  }

  const p0 = pathPoints3D[0];
  const t0 = segDirs[0];
  const xAxis = unit3(profileSk.plane.xAxis);
  const normal = unit3(profileSk.plane.normal);
  const yAxis = unit3(cross3(normal, xAxis));

  const px = sub3(xAxis, scale3(t0, dot3(xAxis, t0)));
  const py = sub3(yAxis, scale3(t0, dot3(yAxis, t0)));
  const fx0 = len3(px) >= 1e-6 ? unit3(px) : (len3(py) >= 1e-9 ? unit3(py) : defaultPerpAxis(t0));
  const fy0 = unit3(cross3(t0, fx0));
  const flipY =
    Math.abs(dot3(xAxis, t0)) < 1e-3
    && Math.abs(dot3(yAxis, t0)) < 1e-3
    && dot3(yAxis, fy0) < 0;

  // Match resolveSweepProfilePlacement in packages/barocss-cad/src/brep/sweep-solid.ts.
  const o = profileSk.plane.origin;
  const d = sub3(o, p0);
  const dLen = len3(d);
  let shiftX: number;
  let shiftY: number;
  if (len3(o) > 1e-9 && dLen > 1e-4 && Math.abs(dot3(d, t0)) <= 1e-4 * Math.max(1, dLen)) {
    shiftX = -dot3(d, fx0);
    shiftY = -dot3(d, fy0);
  } else if (
    dLen <= 1e-4
    || profile.bounds.minX > 1e-6
    || profile.bounds.maxX < -1e-6
    || profile.bounds.minY > 1e-6
    || profile.bounds.maxY < -1e-6
  ) {
    shiftX = 0;
    shiftY = 0;
  } else {
    shiftX = profile.centroid[0];
    shiftY = flipY ? -profile.centroid[1] : profile.centroid[1];
  }

  const evalInwardReach = (curX: Vec3, curY: Vec3, nIn: Vec3): number => {
    const dx = dot3(curX, nIn);
    const dy = dot3(curY, nIn);
    const raw = profile.support(dx, flipY ? -dy : dy) - shiftX * dx - shiftY * dy;
    return Number.isFinite(raw) ? Math.max(0, raw) : 0;
  };

  let curX: [number, number, number] = fx0;
  let maxExtent = 0;

  for (let k = 1; k <= m - 2; k++) {
    const tIn = segDirs[k - 1];
    const tOut = segDirs[k];
    const cosTheta = Math.max(-1, Math.min(1, dot3(tIn, tOut)));
    const theta = Math.acos(cosTheta);
    if (theta <= 1e-4 || theta >= Math.PI - 1e-3) continue;

    const nIn = unit3(sub3(tOut, scale3(tIn, cosTheta)));
    const curY = unit3(cross3(tIn, curX));
    const reach = evalInwardReach(curX, curY, nIn);
    if (reach > maxExtent) maxExtent = reach;

    // Exact RMF transport across a planar circular arc (zero torsion preserves binormal & X.N).
    const b = unit3(cross3(tIn, tOut));
    const nOut = add3(scale3(tIn, -Math.sin(theta)), scale3(nIn, cosTheta));
    curX = unit3(add3(scale3(nOut, dot3(curX, nIn)), scale3(b, dot3(curX, b))));
  }

  const isClosed = len3(sub3(pathPoints3D[0], pathPoints3D[m - 1])) < 1e-6;
  if (isClosed) {
    const tIn = segDirs[m - 2];
    const tOut = segDirs[0];
    const cosTheta = Math.max(-1, Math.min(1, dot3(tIn, tOut)));
    const theta = Math.acos(cosTheta);
    if (theta > 1e-4 && theta < Math.PI - 1e-3) {
      const nIn = unit3(sub3(tOut, scale3(tIn, cosTheta)));
      const endY = unit3(cross3(tIn, curX));
      const reachEnd = evalInwardReach(curX, endY, nIn);
      if (reachEnd > maxExtent) maxExtent = reachEnd;
      // Also check start frame projected onto tIn in case closed-loop twist redistribution shifts curX.
      const fxOnIn = sub3(fx0, scale3(tIn, dot3(fx0, tIn)));
      if (len3(fxOnIn) > 1e-6) {
        const altX = unit3(fxOnIn);
        const altY = unit3(cross3(tIn, altX));
        const reachStart = evalInwardReach(altX, altY, nIn);
        if (reachStart > maxExtent) maxExtent = reachStart;
      }
    }
  }

  return maxExtent;
}
