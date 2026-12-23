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
