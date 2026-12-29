export type Vec3Tuple = readonly [number, number, number];

export interface DexelSpan {
  readonly min: number;
  readonly max: number;
}

export interface MultiDexelGrid {
  readonly uCount: number;
  readonly vCount: number;
  readonly uMin: number;
  readonly vMin: number;
  readonly step: number;
  /** Exact per-cell pitch along U (`(uMax - uMin) / uCount`). */
  readonly uStep: number;
  /** Exact per-cell pitch along V (`(vMax - vMin) / vCount`). */
  readonly vStep: number;
  readonly rays: DexelSpan[][];
}

export interface MultiDexelStock {
  readonly min: Vec3Tuple;
  readonly max: Vec3Tuple;
  readonly step: number;
  /** Rays along +Z indexed over (x, y). */
  readonly zGrid: MultiDexelGrid;
  /** Rays along +X indexed over (y, z). */
  readonly xGrid: MultiDexelGrid;
  /** Rays along +Y indexed over (x, z). */
  readonly yGrid: MultiDexelGrid;
}

export interface MultiDexelStockOptions {
  readonly min: Vec3Tuple;
  readonly max: Vec3Tuple;
  readonly step: number;
}

export interface TrochoidalPoint {
  readonly x: number;
  readonly y: number;
  readonly feedMode: 'engage' | 'retract';
}

const EPS = 1e-9;

function subtractInterval(spans: DexelSpan[], cutMin: number, cutMax: number): DexelSpan[] {
  if (cutMax <= cutMin + EPS) return spans;
  const next: DexelSpan[] = [];
  for (const s of spans) {
    if (cutMax <= s.min + EPS || cutMin >= s.max - EPS) {
      next.push(s);
      continue;
    }
    if (cutMin > s.min + EPS) {
      next.push({ min: s.min, max: cutMin });
    }
    if (cutMax < s.max - EPS) {
      next.push({ min: cutMax, max: s.max });
    }
  }
  return next;
}

function makeGrid(
  uMin: number,
  uMax: number,
  vMin: number,
  vMax: number,
  axisMin: number,
  axisMax: number,
  step: number,
): MultiDexelGrid {
  const uCount = Math.max(1, Math.round((uMax - uMin) / step));
  const vCount = Math.max(1, Math.round((vMax - vMin) / step));
  const uStep = (uMax - uMin) / uCount;
  const vStep = (vMax - vMin) / vCount;
  const rays: DexelSpan[][] = new Array(uCount * vCount);
  for (let i = 0; i < rays.length; i++) {
    rays[i] = [{ min: axisMin, max: axisMax }];
  }
  return { uCount, vCount, uMin, vMin, step, uStep, vStep, rays };
}

/**
 * Creates a tri-dexel (X/Y/Z) volumetric In-Process Workpiece (IPW) stock model.
 * Each ray stores sorted disjoint intervals, supporting undercuts and internal cavities.
 */
export function createMultiDexelStock(options: MultiDexelStockOptions): MultiDexelStock {
  const { min, max, step } = options;
  if (!Number.isFinite(step) || step <= 0) {
    throw new Error('step must be a positive finite number');
  }
  for (let i = 0; i < 3; i++) {
    if (!Number.isFinite(min[i]) || !Number.isFinite(max[i]) || max[i] <= min[i]) {
      throw new Error(`Invalid stock bounds on axis ${i}`);
    }
  }
  return {
    min,
    max,
    step,
    zGrid: makeGrid(min[0], max[0], min[1], max[1], min[2], max[2], step),
    xGrid: makeGrid(min[1], max[1], min[2], max[2], min[0], max[0], step),
    yGrid: makeGrid(min[0], max[0], min[2], max[2], min[1], max[1], step),
  };
}

/**
 * Subtracts a Z-axis cylindrical cutter volume from all three dexel grids.
 * Supports undercuts when `zBottom > stock.min[2]` and `zTop < stock.max[2]`.
 */
export function subtractCylinderFromStock(
  stock: MultiDexelStock,
  cx: number,
  cy: number,
  zBottom: number,
  zTop: number,
  radius: number,
): void {
  if (
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !Number.isFinite(zBottom) ||
    !Number.isFinite(zTop) ||
    !Number.isFinite(radius)
  ) {
    throw new Error('Cutter parameters must be finite numbers');
  }
  if (radius <= 0 || zTop <= zBottom) {
    throw new Error('radius must be positive and zTop must exceed zBottom');
  }

  const r2 = radius * radius;

  // Z-rays: (u=x, v=y), cut interval [zBottom, zTop]
  for (let iy = 0; iy < stock.zGrid.vCount; iy++) {
    const y = stock.zGrid.vMin + (iy + 0.5) * stock.zGrid.vStep;
    const dy = y - cy;
    if (Math.abs(dy) >= radius) continue;
    for (let ix = 0; ix < stock.zGrid.uCount; ix++) {
      const x = stock.zGrid.uMin + (ix + 0.5) * stock.zGrid.uStep;
      const dx = x - cx;
      if (dx * dx + dy * dy <= r2) {
        const idx = iy * stock.zGrid.uCount + ix;
        stock.zGrid.rays[idx] = subtractInterval(stock.zGrid.rays[idx], zBottom, zTop);
      }
    }
  }

  // X-rays: (u=y, v=z), cut interval [cx - halfX, cx + halfX]
  for (let iz = 0; iz < stock.xGrid.vCount; iz++) {
    const z = stock.xGrid.vMin + (iz + 0.5) * stock.xGrid.vStep;
    if (z < zBottom || z > zTop) continue;
    for (let iy = 0; iy < stock.xGrid.uCount; iy++) {
      const y = stock.xGrid.uMin + (iy + 0.5) * stock.xGrid.uStep;
      const dy = y - cy;
      if (Math.abs(dy) >= radius) continue;
      const halfX = Math.sqrt(Math.max(0, r2 - dy * dy));
      const idx = iz * stock.xGrid.uCount + iy;
      stock.xGrid.rays[idx] = subtractInterval(stock.xGrid.rays[idx], cx - halfX, cx + halfX);
    }
  }

  // Y-rays: (u=x, v=z), cut interval [cy - halfY, cy + halfY]
  for (let iz = 0; iz < stock.yGrid.vCount; iz++) {
    const z = stock.yGrid.vMin + (iz + 0.5) * stock.yGrid.vStep;
    if (z < zBottom || z > zTop) continue;
    for (let ix = 0; ix < stock.yGrid.uCount; ix++) {
      const x = stock.yGrid.uMin + (ix + 0.5) * stock.yGrid.uStep;
      const dx = x - cx;
      if (Math.abs(dx) >= radius) continue;
      const halfY = Math.sqrt(Math.max(0, r2 - dx * dx));
      const idx = iz * stock.yGrid.uCount + ix;
      stock.yGrid.rays[idx] = subtractInterval(stock.yGrid.rays[idx], cy - halfY, cy + halfY);
    }
  }
}

function gridVolume(grid: MultiDexelGrid): number {
  const cellArea = grid.uStep * grid.vStep;
  let totalLength = 0;
  for (const ray of grid.rays) {
    for (const span of ray) {
      totalLength += Math.max(0, span.max - span.min);
    }
  }
  return totalLength * cellArea;
}

export interface TiltedToolSubtractionResult {
  readonly raysModified: number;
  readonly cutBoundsMM: {
    readonly min: Vec3Tuple;
    readonly max: Vec3Tuple;
  } | null;
}

export interface MultiDexelStockInspection {
  readonly remainingVolumeMm3: number;
  readonly gridVolumesMm3: {
    readonly x: number;
    readonly y: number;
    readonly z: number;
  };
  readonly totalRays: number;
  /** Number of Z-axis dexel rays containing >= 2 disjoint solid spans (proves overhangs / tilted undercuts unrepresentable by a 2.5D Z-heightfield). */
  readonly undercutRayCount: number;
}

/**
 * Exact analytic intersection of a 3D line `o + t * d` (`|d| = 1`) with a finite tilted cylinder
 * starting at `base` along unit `axis` of length `length` and radius `radius`.
 */
function intersectRayFiniteCylinder(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  bx: number,
  by: number,
  bz: number,
  ux: number,
  uy: number,
  uz: number,
  length: number,
  radius2: number,
): readonly [number, number] | null {
  const mx = ox - bx;
  const my = oy - by;
  const mz = oz - bz;

  const mu = mx * ux + my * uy + mz * uz;
  const du = dx * ux + dy * uy + dz * uz;

  // Axial slab constraint: 0 <= mu + t * du <= length
  let tSlabMin = -Infinity;
  let tSlabMax = Infinity;
  if (Math.abs(du) <= 1e-12) {
    if (mu < -EPS || mu > length + EPS) return null;
  } else {
    const t0 = -mu / du;
    const t1 = (length - mu) / du;
    tSlabMin = Math.min(t0, t1);
    tSlabMax = Math.max(t0, t1);
  }

  // Radial cylinder constraint: |(m - mu*u) + t*(d - du*u)|^2 <= radius2
  const mpx = mx - mu * ux;
  const mpy = my - mu * uy;
  const mpz = mz - mu * uz;
  const dpx = dx - du * ux;
  const dpy = dy - du * uy;
  const dpz = dz - du * uz;

  const a = dpx * dpx + dpy * dpy + dpz * dpz;
  const c = mpx * mpx + mpy * mpy + mpz * mpz - radius2;

  let tRadMin = -Infinity;
  let tRadMax = Infinity;
  if (a <= 1e-12) {
    if (c > 0) return null;
  } else {
    const b = 2 * (mpx * dpx + mpy * dpy + mpz * dpz);
    const disc = b * b - 4 * a * c;
    if (disc < 0) return null;
    const sqrtD = Math.sqrt(disc);
    const inv2a = 0.5 / a;
    tRadMin = (-b - sqrtD) * inv2a;
    tRadMax = (-b + sqrtD) * inv2a;
  }

  const tEnter = Math.max(tSlabMin, tRadMin);
  const tExit = Math.min(tSlabMax, tRadMax);
  if (tExit <= tEnter + EPS) return null;
  return [tEnter, tExit];
}

function intersectRaySphere(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  cx: number,
  cy: number,
  cz: number,
  radius2: number,
): readonly [number, number] | null {
  const mx = ox - cx;
  const my = oy - cy;
  const mz = oz - cz;
  const b = mx * dx + my * dy + mz * dz;
  const c = mx * mx + my * my + mz * mz - radius2;
  const disc = b * b - c;
  if (disc < 0) return null;
  const s = Math.sqrt(disc);
  const t0 = -b - s;
  const t1 = -b + s;
  if (t1 <= t0 + EPS) return null;
  return [t0, t1];
}

function clipIntervalToAxialSlab(
  interval: readonly [number, number],
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  tip: Vec3Tuple,
  axis: Vec3Tuple,
  sMin: number,
  sMax: number,
): readonly [number, number] | null {
  const mu = (ox - tip[0]) * axis[0] + (oy - tip[1]) * axis[1] + (oz - tip[2]) * axis[2];
  const du = dx * axis[0] + dy * axis[1] + dz * axis[2];
  let tSlabMin = -Infinity;
  let tSlabMax = Infinity;
  if (Math.abs(du) <= 1e-12) {
    if (mu < sMin - EPS || mu >= sMax - EPS) return null;
  } else {
    const t0 = (sMin - mu) / du;
    const t1 = (sMax - mu) / du;
    tSlabMin = Math.min(t0, t1);
    tSlabMax = Math.max(t0, t1);
  }
  const tEnter = Math.max(interval[0], tSlabMin);
  const tExit = Math.min(interval[1], tSlabMax);
  if (tExit <= tEnter + EPS) return null;
  return [tEnter, tExit];
}

function intersectRayTiltedTool(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  tip: Vec3Tuple,
  axis: Vec3Tuple,
  fluteLength: number,
  radius: number,
  tipKind: 'flat' | 'ball',
): readonly [number, number] | null {
  const r2 = radius * radius;
  if (tipKind === 'ball') {
    // Ball sphere is always centered at tip + radius * axis (lowest point == tip, never gouges below tip)
    // and clipped strictly to the axial slab s in [0, min(radius, fluteLength)] (exact lower hemisphere/cap).
    const cx = tip[0] + axis[0] * radius;
    const cy = tip[1] + axis[1] * radius;
    const cz = tip[2] + axis[2] * radius;
    const rawSphereHit = intersectRaySphere(ox, oy, oz, dx, dy, dz, cx, cy, cz, r2);
    const ballCapMaxS = Math.min(radius, fluteLength);
    const ballHit = rawSphereHit
      ? clipIntervalToAxialSlab(rawSphereHit, ox, oy, oz, dx, dy, dz, tip, axis, 0, ballCapMaxS)
      : null;
    const cylLen = fluteLength - radius;
    const cylHit = cylLen > EPS
      ? intersectRayFiniteCylinder(ox, oy, oz, dx, dy, dz, cx, cy, cz, axis[0], axis[1], axis[2], cylLen, r2)
      : null;
    if (!ballHit) return cylHit;
    if (!cylHit) return ballHit;
    return [Math.min(ballHit[0], cylHit[0]), Math.max(ballHit[1], cylHit[1])];
  }
  return intersectRayFiniteCylinder(
    ox,
    oy,
    oz,
    dx,
    dy,
    dz,
    tip[0],
    tip[1],
    tip[2],
    axis[0],
    axis[1],
    axis[2],
    fluteLength,
    r2,
  );
}

/**
 * Subtracts an arbitrarily tilted 5-axis cylindrical (flat or ball-nose) cutter volume from all
 * three orthogonal dexel grids (`xGrid`, `yGrid`, `zGrid`) using exact analytic ray-cylinder/sphere
 * intersections with tight 3D AABB culling. Supports arbitrary tilt angles and undercuts (#4887).
 */
export function subtractTiltedToolFromStock(
  stock: MultiDexelStock,
  tip: Vec3Tuple,
  toolAxis: Vec3Tuple,
  fluteLength: number,
  radius: number,
  tipKind: 'flat' | 'ball' = 'flat',
): TiltedToolSubtractionResult {
  if (
    !Number.isFinite(tip[0]) || !Number.isFinite(tip[1]) || !Number.isFinite(tip[2])
    || !Number.isFinite(toolAxis[0]) || !Number.isFinite(toolAxis[1]) || !Number.isFinite(toolAxis[2])
    || !Number.isFinite(fluteLength) || !Number.isFinite(radius)
  ) {
    throw new RangeError('subtractTiltedToolFromStock: tip, toolAxis, fluteLength, and radius must be finite');
  }
  const axisLen = Math.hypot(toolAxis[0], toolAxis[1], toolAxis[2]);
  if (!(axisLen > 1e-12)) {
    throw new RangeError('subtractTiltedToolFromStock: toolAxis must be a non-zero 3D vector');
  }
  if (!(fluteLength > 0) || !(radius > 0)) {
    throw new RangeError('subtractTiltedToolFromStock: fluteLength and radius must be positive');
  }
  if (tipKind !== 'flat' && tipKind !== 'ball') {
    throw new RangeError(`subtractTiltedToolFromStock: unsupported tipKind "${String(tipKind)}"`);
  }

  const axis: Vec3Tuple = [toolAxis[0] / axisLen, toolAxis[1] / axisLen, toolAxis[2] / axisLen];
  const top: Vec3Tuple = [
    tip[0] + axis[0] * fluteLength,
    tip[1] + axis[1] * fluteLength,
    tip[2] + axis[2] * fluteLength,
  ];
  const pad = radius + 1e-6;
  const minX = Math.min(tip[0], top[0]) - pad;
  const maxX = Math.max(tip[0], top[0]) + pad;
  const minY = Math.min(tip[1], top[1]) - pad;
  const maxY = Math.max(tip[1], top[1]) + pad;
  const minZ = Math.min(tip[2], top[2]) - pad;
  const maxZ = Math.max(tip[2], top[2]) + pad;

  let raysModified = 0;
  let cutMinX = Infinity, cutMinY = Infinity, cutMinZ = Infinity;
  let cutMaxX = -Infinity, cutMaxY = -Infinity, cutMaxZ = -Infinity;

  const recordCutBounds = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void => {
    cutMinX = Math.min(cutMinX, x0, x1);
    cutMaxX = Math.max(cutMaxX, x0, x1);
    cutMinY = Math.min(cutMinY, y0, y1);
    cutMaxY = Math.max(cutMaxY, y0, y1);
    cutMinZ = Math.min(cutMinZ, z0, z1);
    cutMaxZ = Math.max(cutMaxZ, z0, z1);
  };

  const clampIdx = (v: number, count: number) => Math.max(0, Math.min(count - 1, v));

  // 1. Z-rays: (u=x, v=y), ray direction +Z
  if (maxX >= stock.min[0] && minX <= stock.max[0] && maxY >= stock.min[1] && minY <= stock.max[1]) {
    const g = stock.zGrid;
    const ix0 = clampIdx(Math.floor((minX - g.uMin) / g.uStep), g.uCount);
    const ix1 = clampIdx(Math.floor((maxX - g.uMin) / g.uStep), g.uCount);
    const iy0 = clampIdx(Math.floor((minY - g.vMin) / g.vStep), g.vCount);
    const iy1 = clampIdx(Math.floor((maxY - g.vMin) / g.vStep), g.vCount);
    for (let iy = iy0; iy <= iy1; iy++) {
      const y = g.vMin + (iy + 0.5) * g.vStep;
      for (let ix = ix0; ix <= ix1; ix++) {
        const x = g.uMin + (ix + 0.5) * g.uStep;
        const hit = intersectRayTiltedTool(x, y, 0, 0, 0, 1, tip, axis, fluteLength, radius, tipKind);
        if (!hit) continue;
        const idx = iy * g.uCount + ix;
        const before = g.rays[idx];
        const next = subtractInterval(before, hit[0], hit[1]);
        if (next !== before) {
          // Verify actual stock removal occurred on this ray.
          let lenBefore = 0, lenAfter = 0;
          for (const s of before) lenBefore += s.max - s.min;
          for (const s of next) lenAfter += s.max - s.min;
          if (lenAfter < lenBefore - EPS) {
            g.rays[idx] = next;
            raysModified++;
            const zLo = Math.max(stock.min[2], hit[0]);
            const zHi = Math.min(stock.max[2], hit[1]);
            if (zHi > zLo) recordCutBounds(x, y, zLo, x, y, zHi);
          }
        }
      }
    }
  }

  // 2. X-rays: (u=y, v=z), ray direction +X
  if (maxY >= stock.min[1] && minY <= stock.max[1] && maxZ >= stock.min[2] && minZ <= stock.max[2]) {
    const g = stock.xGrid;
    const iy0 = clampIdx(Math.floor((minY - g.uMin) / g.uStep), g.uCount);
    const iy1 = clampIdx(Math.floor((maxY - g.uMin) / g.uStep), g.uCount);
    const iz0 = clampIdx(Math.floor((minZ - g.vMin) / g.vStep), g.vCount);
    const iz1 = clampIdx(Math.floor((maxZ - g.vMin) / g.vStep), g.vCount);
    for (let iz = iz0; iz <= iz1; iz++) {
      const z = g.vMin + (iz + 0.5) * g.vStep;
      for (let iy = iy0; iy <= iy1; iy++) {
        const y = g.uMin + (iy + 0.5) * g.uStep;
        const hit = intersectRayTiltedTool(0, y, z, 1, 0, 0, tip, axis, fluteLength, radius, tipKind);
        if (!hit) continue;
        const idx = iz * g.uCount + iy;
        const before = g.rays[idx];
        const next = subtractInterval(before, hit[0], hit[1]);
        if (next !== before) {
          let lenBefore = 0, lenAfter = 0;
          for (const s of before) lenBefore += s.max - s.min;
          for (const s of next) lenAfter += s.max - s.min;
          if (lenAfter < lenBefore - EPS) {
            g.rays[idx] = next;
            raysModified++;
            const xLo = Math.max(stock.min[0], hit[0]);
            const xHi = Math.min(stock.max[0], hit[1]);
            if (xHi > xLo) recordCutBounds(xLo, y, z, xHi, y, z);
          }
        }
      }
    }
  }

  // 3. Y-rays: (u=x, v=z), ray direction +Y
  if (maxX >= stock.min[0] && minX <= stock.max[0] && maxZ >= stock.min[2] && minZ <= stock.max[2]) {
    const g = stock.yGrid;
    const ix0 = clampIdx(Math.floor((minX - g.uMin) / g.uStep), g.uCount);
    const ix1 = clampIdx(Math.floor((maxX - g.uMin) / g.uStep), g.uCount);
    const iz0 = clampIdx(Math.floor((minZ - g.vMin) / g.vStep), g.vCount);
    const iz1 = clampIdx(Math.floor((maxZ - g.vMin) / g.vStep), g.vCount);
    for (let iz = iz0; iz <= iz1; iz++) {
      const z = g.vMin + (iz + 0.5) * g.vStep;
      for (let ix = ix0; ix <= ix1; ix++) {
        const x = g.uMin + (ix + 0.5) * g.uStep;
        const hit = intersectRayTiltedTool(x, 0, z, 0, 1, 0, tip, axis, fluteLength, radius, tipKind);
        if (!hit) continue;
        const idx = iz * g.uCount + ix;
        const before = g.rays[idx];
        const next = subtractInterval(before, hit[0], hit[1]);
        if (next !== before) {
          let lenBefore = 0, lenAfter = 0;
          for (const s of before) lenBefore += s.max - s.min;
          for (const s of next) lenAfter += s.max - s.min;
          if (lenAfter < lenBefore - EPS) {
            g.rays[idx] = next;
            raysModified++;
            const yLo = Math.max(stock.min[1], hit[0]);
            const yHi = Math.min(stock.max[1], hit[1]);
            if (yHi > yLo) recordCutBounds(x, yLo, z, x, yHi, z);
          }
        }
      }
    }
  }

  return {
    raysModified,
    cutBoundsMM: Number.isFinite(cutMinX)
      ? { min: [cutMinX, cutMinY, cutMinZ], max: [cutMaxX, cutMaxY, cutMaxZ] }
      : null,
  };
}

/**
 * Inspects volumetric remaining stock across all three dexel grids and counts undercut rays
 * (rays split into >= 2 disjoint solid intervals).
 */
export function inspectMultiDexelStock(stock: MultiDexelStock): MultiDexelStockInspection {
  const vx = gridVolume(stock.xGrid);
  const vy = gridVolume(stock.yGrid);
  const vz = gridVolume(stock.zGrid);
  let undercutRayCount = 0;
  for (const ray of stock.zGrid.rays) {
    if (ray.length >= 2) undercutRayCount++;
  }
  return {
    remainingVolumeMm3: (vx + vy + vz) / 3,
    gridVolumesMm3: { x: vx, y: vy, z: vz },
    totalRays: stock.xGrid.rays.length + stock.yGrid.rays.length + stock.zGrid.rays.length,
    undercutRayCount,
  };
}

/**
 * Estimates remaining volumetric IPW stock by averaging the X, Y, and Z dexel integrals.
 */
export function estimateStockVolume(stock: MultiDexelStock): number {
  return (gridVolume(stock.xGrid) + gridVolume(stock.yGrid) + gridVolume(stock.zGrid)) / 3;
}

/**
 * Generates a constant-engagement trochoidal roughing slot path whose forward
 * step is bounded by `stepover` to limit radial chip load.
 */
export function generateTrochoidalSlotPath(
  xStart: number,
  xEnd: number,
  yCenter: number,
  slotWidth: number,
  toolDiameter: number,
  stepover: number,
  segmentsPerLoop: number = 12,
): TrochoidalPoint[] {
  if (
    !Number.isFinite(xStart) ||
    !Number.isFinite(xEnd) ||
    !Number.isFinite(yCenter) ||
    !Number.isFinite(slotWidth) ||
    !Number.isFinite(toolDiameter) ||
    !Number.isFinite(stepover)
  ) {
    throw new Error('Trochoidal slot parameters must be finite numbers');
  }
  if (toolDiameter <= 0 || slotWidth <= toolDiameter) {
    throw new Error('slotWidth must exceed positive toolDiameter');
  }
  if (stepover <= 0 || xEnd <= xStart) {
    throw new Error('stepover must be positive and xEnd must exceed xStart');
  }
  if (!Number.isInteger(segmentsPerLoop) || segmentsPerLoop < 4) {
    throw new Error('segmentsPerLoop must be an integer >= 4');
  }

  const toolRadius = 0.5 * toolDiameter;
  if (xEnd - xStart < toolDiameter) {
    throw new Error('Slot length (xEnd - xStart) must be at least toolDiameter');
  }
  const loopRadiusY = 0.5 * (slotWidth - toolDiameter);
  const maxLoopRadiusX = Math.max(0, 0.5 * (xEnd - xStart) - toolRadius);
  const loopRadiusX = Math.min(loopRadiusY, maxLoopRadiusX);
  const cxMin = xStart + loopRadiusX + toolRadius;
  const cxMax = xEnd - loopRadiusX - toolRadius;
  const travelX = Math.max(0, cxMax - cxMin);
  const loopCount = Math.max(1, Math.ceil(travelX / stepover));
  const totalSteps = loopCount * segmentsPerLoop;
  const pts: TrochoidalPoint[] = [];

  for (let k = 0; k < totalSteps; k++) {
    const u = totalSteps > 1 ? k / (totalSteps - 1) : 0;
    const cx = cxMin + travelX * u;
    const theta = ((k % segmentsPerLoop) / segmentsPerLoop) * Math.PI * 2;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    pts.push({
      x: cx + loopRadiusX * cosT,
      y: yCenter + loopRadiusY * sinT,
      feedMode: cosT >= 0 ? 'engage' : 'retract',
    });
  }

  return pts;
}
